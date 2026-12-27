package workspace

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"

	"agent-workbench/internal/shared"
)

// Assemble the proposed result in the read-only review session's temporary
// object store. Neither Main nor a contributor's index is changed.
func (m *Manager) featureCandidate(w http.ResponseWriter, ctx context.Context, q shared.FeatureCandidateQuery) {
	ctx, cancel := context.WithTimeout(ctx, gitSnapshotTimeout)
	defer cancel()
	var source bytes.Buffer
	archive := zip.NewWriter(&source)
	result := shared.FeatureCandidate{Inputs: map[string]string{}, Versions: map[string]string{}}
	if len(q.Landed) > 0 {
		result.Landed = make(map[string]string)
	}
	evidenceBytes := shared.FeatureEvidenceLimit - 2 // JSON array brackets
	if q.Evidence {
		result.Evidence = &shared.FeatureEvidence{Files: []shared.FeatureFile{}}
	}
	var conflicts []string
	var conflictRepo, conflictTarget string
	digests, inputs := map[string]hash.Hash{}, map[string]hash.Hash{}
	for _, id := range q.WorkIDs {
		digests[id] = sha256.New()
		inputs[id] = sha256.New()
	}
	err := withProjectLock(ctx, m.project, func() error {
		remaining := int64(shared.FileReviewLimit)
		for n, repo := range m.reviewRepositories() {
			rel := m.repositoryDirectory(repo.Name)
			var combined, landedTree string
			var target reviewGit
			var tree shared.FeatureTree
			for i, id := range q.WorkIDs {
				task := filepath.Join("worktrees", id, rel)
				main, branch, err := m.reviewCheckouts(ctx, filepath.Join("main", rel), task)
				if err != nil {
					return err
				}
				target = main
				if commit := q.Landed[repo.Name]; i == 0 && commit != "" {
					// Check local objects before writing any temporary preview commits.
					// A tag or abbreviated object ID must never stand in for a commit.
					if id, err := main.value("rev-parse", "--verify", commit+"^{commit}"); err == nil && id == commit {
						landedTree, _ = main.value("rev-parse", "--verify", commit+"^{tree}")
					}
				}
				p := approvalRepository{main: main, task: branch, ref: "refs/heads/task/" + id, branchName: q.Targets[repo.Name]}
				var nested []shared.ProjectRepository
				if len(m.cfg.Repositories) > 1 && rel == "" {
					nested = m.cfg.Repositories
				}
				mainRef, err := p.prepare(filepath.Join(reviewTemp(ctx, ""), fmt.Sprintf("candidate-%d-%d", n, i)), nested)
				if err != nil {
					return err
				}
				p.writeVersion(digests[id], task, mainRef)
				fmt.Fprintf(inputs[id], "%s\x00%s\x00%s\x00%s\x00", task, p.head, mainRef, p.tree)
				if i == 0 {
					combined = p.target
					tree = shared.FeatureTree{Name: repo.Name, Target: p.target, Branch: strings.TrimPrefix(mainRef, "refs/heads/")}
				} else if tree.Target != p.target || tree.Branch != strings.TrimPrefix(mainRef, "refs/heads/") {
					return errReviewChanged
				}
				if len(p.changed) == 0 && p.ahead == 0 {
					continue
				}
				if !tree.Changed && len(p.changed) == 0 {
					tree.SourceHead = p.head
				} else {
					tree.SourceHead = ""
				}
				if e := result.Evidence; e != nil && !e.Truncated {
					_, files, err := p.reviewFiles(rel)
					if err != nil {
						// Missing advisory evidence must not block testing the candidate.
						result.Evidence = nil
					}
					for _, file := range files {
						row := shared.FeatureFile{WorkID: id, Repository: repo.Name, WorktreeReviewFile: file}
						data, _ := json.Marshal(row)
						evidenceBytes -= len(data) + 1
						if evidenceBytes < 0 {
							e.Truncated = true
							break
						}
						e.Files = append(e.Files, row)
					}
				}
				head := p.head
				if len(p.changed) > 0 {
					head, err = branch.value("commit-tree", p.tree, "-p", p.head, "-m", "Preview feature")
					if err != nil {
						return err
					}
				}
				merged, paths, err := main.mergeTree(combined, head)
				if err != nil {
					return err
				}
				if len(paths) > 0 {
					conflictRepo, conflictTarget = tree.Name, tree.Target
					for _, path := range paths[:min(16, len(paths))] {
						conflicts = append(conflicts, filepath.Join(rel, path))
					}
					return errMergeConflict
				}
				combined, err = main.value("commit-tree", merged, "-p", combined, "-p", head, "-m", "Preview combined feature")
				if err != nil {
					return err
				}
				tree.Changed = true
			}
			var err error
			tree.Tree, err = target.value("rev-parse", combined+"^{tree}")
			if err != nil {
				return err
			}
			result.Repositories = append(result.Repositories, tree)
			if landedTree != "" && landedTree == tree.Tree {
				result.Landed[repo.Name] = q.Landed[repo.Name]
			}
			if q.Source {
				if err := writeFeatureTree(archive, target, tree.Tree, rel, &remaining); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if errors.Is(err, errReviewFileTooLarge) {
		shared.Error(w, 413, "FEATURE_SOURCE_TOO_LARGE")
		return
	}
	if errors.Is(err, errMergeConflict) {
		shared.JSON(w, 409, struct {
			shared.APIError
			Conflicts  []string `json:"conflicts"`
			Repository string   `json:"repository"`
			Target     string   `json:"target"`
		}{shared.NewAPIError(409, "WORKTREE_MERGE_CONFLICT"), conflicts, conflictRepo, conflictTarget})
		return
	}
	if err != nil {
		writeReviewFailure(w, err)
		return
	}
	for id, h := range digests {
		result.Inputs[id] = fmt.Sprintf("%x", inputs[id].Sum(nil))
		result.Versions[id] = fmt.Sprintf("%x", h.Sum(nil))
	}
	if q.Source {
		if err := archive.Close(); err != nil || source.Len() > shared.FileReviewLimit {
			shared.Error(w, 413, "FEATURE_SOURCE_TOO_LARGE")
			return
		}
		result.Source = source.Bytes()
	}
	shared.JSON(w, 200, result)
}

// Batch the exact blobs to avoid attribute substitutions, links and tree
// traversal during export. Do not include private worker or request paths.
func writeFeatureTree(archive *zip.Writer, g reviewGit, tree, dir string, remaining *int64) error {
	return visitReviewTree(g, tree, remaining, nil, func(name string, executable bool, data []byte) error {
		hdr := &zip.FileHeader{Name: filepath.Join(dir, name), Method: zip.Deflate}
		hdr.SetMode(0644)
		if executable {
			hdr.SetMode(0755)
		}
		dst, err := archive.CreateHeader(hdr)
		if err != nil {
			return err
		}
		_, err = dst.Write(data)
		return err
	})
}

// Feature exports reject links. An advisory scan may omit them, but must
// report the incomplete input. Never export an unreviewable private path.
func visitReviewTree(g reviewGit, tree string, remaining *int64, skip func(string), visit func(string, bool, []byte) error) error {
	entries, err := g.paths("ls-tree", "-r", "-z", tree)
	if err != nil {
		return err
	}
	var batch strings.Builder
	type file struct {
		name, oid  string
		executable bool
	}
	var files []file
	for _, entry := range entries {
		meta, name, ok := strings.Cut(entry, "\t")
		if !ok {
			return errReviewUnavailable
		}
		if !reviewableProjectPath(name) {
			if skip != nil {
				skip(name)
			}
			continue
		}
		f := strings.Fields(meta)
		if len(f) != 3 || f[1] != "blob" || f[0] != "100644" && f[0] != "100755" {
			if skip != nil {
				skip(name)
				continue
			}
			return errReviewUnavailable
		}
		files = append(files, file{name, f[2], f[0] == "100755"})
		batch.WriteString(f[2] + "\n")
	}
	if len(files) == 0 {
		return nil
	}
	data, err := g.run([]byte(batch.String()), int(*remaining)+len(files)*100, "cat-file", "--batch")
	if err != nil {
		return err
	}
	if data.Overflow {
		return errReviewFileTooLarge
	}
	r := bytes.NewBuffer(data.Data)
	for _, f := range files {
		line, err := r.ReadString('\n')
		if err != nil {
			return err
		}
		n, err := strconv.ParseInt(strings.TrimSpace(strings.TrimPrefix(line, f.oid+" blob ")), 10, 64)
		if err != nil || n < 0 {
			return errReviewUnavailable
		}
		*remaining -= n
		if *remaining < 0 {
			return errReviewFileTooLarge
		}
		blob := r.Next(int(n))
		if int64(len(blob)) != n {
			return errReviewUnavailable
		}
		if err := visit(f.name, f.executable, blob); err != nil {
			return err
		}
		if b, err := r.ReadByte(); err != nil || b != '\n' {
			return errReviewUnavailable
		}
	}
	return nil
}
