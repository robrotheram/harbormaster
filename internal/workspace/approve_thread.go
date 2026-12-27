package workspace

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"agent-workbench/internal/shared"
)

var errReviewFileTooLarge = errors.New("review file too large")

var errStagedChanges = errors.New("staged changes differ from the working files")

type approvalRepository struct {
	branchName, targetRef   string
	alternate               bool
	task, main              reviewGit
	head, target, tree, ref string
	changed                 []string
	ahead                   int
	index                   int
}

func (p approvalRepository) writeVersion(digest io.Writer, task, mainRef string) {
	fmt.Fprintf(digest, "%s\x00%s\x00%s\x00%s\x00%s\x00", task, p.head, mainRef, p.target, p.tree)
}

// Task approval and feature comparisons must describe the same diff,
// including uncommitted content from the prepared tree.
func (p approvalRepository) reviewFiles(rel string) (string, []shared.WorktreeReviewFile, error) {
	base, err := p.task.value("merge-base", p.head, p.target)
	if err != nil {
		return "", nil, err
	}
	entries, err := p.task.paths("diff", "--no-renames", "--raw", "--no-abbrev", "-z", base, p.tree, "--")
	if err != nil || len(entries)%2 != 0 {
		return "", nil, errReviewUnavailable
	}
	var files []shared.WorktreeReviewFile
	for i := 0; i < len(entries); i += 2 {
		header, path := entries[i], entries[i+1]
		fields := strings.Fields(header)
		if !reviewableProjectPath(path) || len(fields) != 5 {
			return "", nil, errReviewUnavailable
		}
		display := filepath.Join(rel, path)
		// Git's raw header includes both modes, both blob IDs and the status.
		files = append(files, shared.WorktreeReviewFile{
			Path: display, Status: fields[4],
			Fingerprint: fmt.Sprintf("%x", sha256.Sum256([]byte(display+"\x00"+header))),
		})
	}
	return base, files, nil
}

// Hold the project lock across the version check and every Git operation.
// If a later repository fails, a fresh preview skips commits already in Main.
func (m *Manager) approveThread(w http.ResponseWriter, ctx context.Context, id string, req shared.WorktreeReviewRequest) {
	var result shared.WorktreeReview
	var scan securityReview
	if req.Action == "security-scan" {
		// Only the isolated project reader runs without network, grants or a
		// worker home. Never fall back to running a scanner in a live task.
		if !m.readOnlyProject {
			shared.Error(w, 503, "WORKTREE_UNAVAILABLE")
			return
		}
		scan = newSecurityReview(ctx, "/opt/review")
		defer scan.close()
	}
	err := withProjectLock(ctx, m.project, func() error {
		tmp, err := os.MkdirTemp(reviewTemp(ctx, m.project.Name()), ".review-")
		if err != nil {
			return err
		}
		defer os.RemoveAll(tmp)
		digest := sha256.New()
		receipts, err := readIntegration(m.project, id)
		if err != nil {
			return err
		}
		var plans []approvalRepository
		foundPath := false
		var fileGit reviewGit
		var fileObject string
		for i, repo := range m.reviewRepositories() {
			rel := m.repositoryDirectory(repo.Name)
			main, task := filepath.Join("main", rel), filepath.Join("worktrees", id, rel)
			target, source, err := m.reviewCheckouts(ctx, main, task)
			if err != nil {
				return err
			}
			p := approvalRepository{branchName: req.Targets[repo.Name], main: target, task: source, ref: "refs/heads/task/" + id, index: i}
			var nested []shared.ProjectRepository
			if len(m.cfg.Repositories) > 1 && rel == "" {
				nested = m.cfg.Repositories
			}
			mainRef, err := p.prepare(filepath.Join(tmp, strconv.Itoa(i)), nested)
			if err != nil {
				return err
			}
			p.writeVersion(digest, task, mainRef)
			row := shared.WorktreeRepository{
				Name: repo.Name, Branch: strings.TrimPrefix(mainRef, "refs/heads/"), Head: p.head, Target: p.target, Tree: p.tree,
				Pending: len(p.changed) > 0 || p.ahead > 0,
			}
			receipts[repo.Name].reconcile(p.main, &row)
			result.Repositories = append(result.Repositories, row)
			base, files, err := p.reviewFiles(rel)
			if err != nil {
				return err
			}
			for i := range files {
				files[i].Repo = repo.Name
			}
			if req.Action == "approval-preview" && req.Path == "" {
				p.reviewStats(base, rel, files)
			}
			if req.Action == "security-scan" {
				scan.add(repo.Name, rel, p.task, base, p.tree, files)
				continue
			}
			result.Files = append(result.Files, files...)
			for _, file := range files {
				if req.Path == file.Path {
					path := strings.TrimPrefix(file.Path, rel+"/")
					foundPath = true
					if req.FileSide != "" {
						// Both the path and the tree come from this diff, never an arbitrary ref.
						tree := p.tree
						if req.FileSide == "before" {
							tree = base
						}
						if req.FileSide == "before" && file.Status == "A" || req.FileSide == "after" && file.Status == "D" {
							return errReviewChanged
						}
						fileGit, fileObject = p.task, tree+":"+path
						continue
					}
					out, err := p.task.run(nil, 128<<10, "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color", base, p.tree, "--", path)
					if err != nil {
						return err
					}
					result.Patch, result.Truncated = string(out.Data), out.Overflow
				}
			}
			result.CommitsAhead += p.ahead
			result.Uncommitted = result.Uncommitted || len(p.changed) > 0
			if len(p.changed) == 0 && p.ahead == 0 {
				continue
			}
			if base != p.target {
				head := p.head
				if len(p.changed) > 0 {
					head, err = p.task.value("commit-tree", p.tree, "-p", p.head, "-m", "Preview thread changes")
					if err != nil {
						return err
					}
				}
				_, conflicts, err := p.main.mergeTree(p.target, head)
				if err != nil {
					return err
				}
				for _, path := range conflicts {
					result.Conflicts = append(result.Conflicts, filepath.Join(rel, path))
				}
			}
			plans = append(plans, p)
		}
		result.Version = fmt.Sprintf("%x", digest.Sum(nil))
		// A completed receipt belongs to the previous integration until a
		// new edit is made. Carry results forward only on partial retries.
		if len(plans) > 0 && !slices.ContainsFunc(result.Repositories, func(r shared.WorktreeRepository) bool {
			return r.ExpectedHead != "" && r.IntegratedHead == ""
		}) {
			for i := range result.Repositories {
				result.Repositories[i].ExpectedHead = ""
				result.Repositories[i].IntegratedHead = ""
			}
		}
		if req.Version != "" && req.Version != result.Version || req.Path != "" && !foundPath {
			return errReviewChanged
		}
		if req.Action == "security-scan" {
			scan.capture()
			return nil
		}
		if req.FileSide != "" {
			// Read only after verifying the complete multi-repository revision.
			size, err := fileGit.value("cat-file", "-s", fileObject)
			if err != nil {
				return err
			}
			n, err := strconv.ParseInt(size, 10, 64)
			if err != nil {
				return err
			}
			if n > shared.FileReviewLimit {
				return errReviewFileTooLarge
			}
			out, err := fileGit.run(nil, shared.FileReviewLimit, "cat-file", "blob", fileObject)
			if err != nil {
				return err
			}
			if out.Overflow {
				return errReviewFileTooLarge
			}
			result = shared.WorktreeReview{Version: result.Version, File: &shared.FileHandoff{Path: req.Path, Content: out.Data}}
			return nil
		}
		if req.Action == "approval-preview" || len(plans) == 0 {
			return nil
		}
		if len(result.Conflicts) > 0 {
			return errMergeConflict
		}
		if req.Action == "complete-clean" && len(plans) > 0 {
			return errReviewChanged
		}
		for _, p := range plans {
			if err := p.checkTarget(); err != nil {
				return err
			}
		}
		return m.integrateRepositories(id, req.Message, plans, result.Repositories)
	})
	if errors.Is(err, errReviewFileTooLarge) {
		shared.Error(w, 413, "WORKSPACE_FILE_TOO_LARGE")
		return
	}
	if err != nil {
		writeReviewFailure(w, err)
		return
	}
	if req.Action == "security-scan" {
		result = shared.WorktreeReview{Version: result.Version, Security: scan.run(ctx)}
	}
	shared.JSON(w, 200, shared.RepositoryView{Review: &result})
}

func (p *approvalRepository) prepare(index string, nested []shared.ProjectRepository) (string, error) {
	ref, err := p.task.value("symbolic-ref", "HEAD")
	if err != nil || ref != p.ref {
		return "", errReviewUnavailable
	}
	mainRef, err := p.main.value("symbolic-ref", "HEAD")
	if err != nil || !strings.HasPrefix(mainRef, "refs/heads/") || strings.HasPrefix(mainRef, "refs/heads/task/") {
		return "", errReviewUnavailable
	}
	if p.branchName != "" {
		targetRef := "refs/heads/" + p.branchName
		p.alternate = targetRef != mainRef
		mainRef = targetRef
	}
	p.targetRef = mainRef
	if _, err = p.task.idleGitDir(); err != nil {
		return "", err
	}
	if p.head, err = p.task.value("rev-parse", "HEAD"); err != nil {
		return "", err
	}
	if p.target, err = p.main.value("rev-parse", "--verify", mainRef+"^{commit}"); err != nil {
		return "", err
	}
	if p.tree, err = p.task.snapshot(index, p.head, nested...); err != nil {
		return "", err
	}
	if p.changed, err = p.task.paths("diff", "--no-renames", "--name-only", "-z", p.head, p.tree, "--"); err != nil {
		return "", err
	}
	for _, path := range p.changed {
		if !reviewableProjectPath(path) {
			return "", errReviewUnavailable
		}
	}
	// Preserve staged content if the working copy no longer contains that version.
	staged, err := p.task.paths("diff", "--cached", "--no-renames", "--name-only", "-z", p.head, "--")
	if err != nil {
		return "", err
	}
	if len(staged) > 0 {
		differ, err := p.task.paths("diff", "--cached", "--no-renames", "--name-only", "-z", p.tree, "--")
		if err != nil {
			return "", err
		}
		slices.Sort(differ)
		for _, path := range staged {
			if _, found := slices.BinarySearch(differ, path); found && reviewableProjectPath(path) {
				return "", errStagedChanges
			}
		}
	}
	p.ahead, err = p.task.commitsAhead(p.target, p.head)
	return mainRef, err
}
