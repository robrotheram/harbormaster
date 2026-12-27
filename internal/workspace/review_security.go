package workspace

import (
	"context"
	"crypto/sha256"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"agent-workbench/internal/shared"
)

// The isolated project reader has a 96 MiB tmpfs shared with Git's private
// index and object database. Reserve at most 16 MiB of blobs for each side
// of the entire review, and cap the number of files (including empty files).
const (
	scanByteLimit    = 16 << 20
	scanFileLimit    = 4096
	scanFindingLimit = 512
)

type securityReview struct {
	dir, tools string
	dbLock     *os.File
	repos      []securityRepository
	result     shared.ReviewSecurity
}

type securityRepository struct {
	name, rel, base, tree string
	git                   reviewGit
	files                 []shared.WorktreeReviewFile
	before, after         *scanTree
}

type scanTree struct {
	dir            string
	files, skipped map[string]bool
}

func newSecurityReview(ctx context.Context, tools string) securityReview {
	s := securityReview{tools: tools, result: shared.ReviewSecurity{Status: "unavailable"}}
	if info, err := os.Stat(filepath.Join(tools, "trivy")); err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0111 == 0 {
		s.skip("", "Trivy is unavailable in this reader image.")
		return s
	}
	dir, err := os.MkdirTemp(reviewTemp(ctx, ""), "scan-")
	if err != nil {
		s.skip("", "No temporary space for security checks.")
		return s
	}
	s.dir = dir
	// Include common project sources omitted by Trivy's path allow rules.
	// Only the trusted configuration outside the scan roots is loaded.
	if err := os.WriteFile(filepath.Join(dir, "review-secrets.yaml"), []byte("disable-allow-rules: [tests, examples, markdown, vendor]\n"), 0400); err != nil {
		s.close()
		s.dir = ""
		s.skip("", "Unable to prepare security checks.")
		return s
	}
	// Pin one published database across every baseline and proposed tree.
	// If unavailable, the embedded checks can run without the shared cache.
	s.result.Scanner = "Trivy " + trivyVersion + " / embedded checks v1"
	lock, updated := openReviewDB(ctx, filepath.Join(tools, "cache"))
	if lock != nil {
		s.dbLock = lock
		s.result.Scanner += " / DB " + updated.UTC().Format(time.RFC3339Nano)
		if time.Since(updated) > 7*24*time.Hour {
			s.skip("", "Vulnerability data is over seven days old. Check the scheduled database refresh.")
		}
	} else {
		s.skip("", "Dependency checks unavailable without the Trivy database.")
	}
	return s
}

func (s *securityReview) skip(repo, reason string) {
	if repo != "" {
		reason = repo + ": " + reason
	}
	s.result.Skipped = append(s.result.Skipped, reason)
}

func (s *securityReview) add(name, rel string, git reviewGit, base, tree string, files []shared.WorktreeReviewFile) {
	s.repos = append(s.repos, securityRepository{name: name, rel: rel, git: git, base: base, tree: tree, files: files})
}

func (s *securityReview) capture() {
	if s.dir == "" {
		return
	}
	digest := sha256.New()
	baseBudget, proposedBudget := scanBudget{scanByteLimit, scanFileLimit}, scanBudget{scanByteLimit, scanFileLimit}
	for i := range s.repos {
		r := &s.repos[i]
		fmt.Fprintf(digest, "%s\x00%s\x00", r.name, r.base)
		r.after = s.freeze(r, r.tree, "proposed", &proposedBudget)
		if len(r.files) == 0 {
			// The raw diff was complete and empty. Scan this tree only once.
			r.before = r.after
		} else {
			r.before = s.freeze(r, r.base, "baseline", &baseBudget)
		}
	}
	s.result.Base = fmt.Sprintf("%x", digest.Sum(nil))
}

type scanBudget struct {
	bytes int64
	files int
}

func (s *securityReview) freeze(r *securityRepository, tree, side string, budget *scanBudget) *scanTree {
	snap := &scanTree{files: map[string]bool{}, skipped: map[string]bool{}}
	var err error
	snap.dir, err = os.MkdirTemp(s.dir, side+"-")
	if err == nil {
		skip := func(name string) { snap.skipped[filepath.Join(r.rel, name)] = true }
		err = visitReviewTree(r.git, tree, &budget.bytes, skip, func(name string, _ bool, data []byte) error {
			if budget.files == 0 {
				return errReviewFileTooLarge
			}
			budget.files--
			path := filepath.Join(snap.dir, name)
			if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
				return err
			}
			snap.files[name] = true
			return os.WriteFile(path, data, 0400)
		})
	}
	if err == nil {
		err = scanDirectories(snap.dir, 0500)
	}
	if err != nil {
		s.skip(r.name, "Could not capture the "+side+" files within scan limits.")
		return nil
	}
	if len(snap.skipped) > 0 {
		s.skip(r.name, fmt.Sprintf("Skipped %d private or non-regular %s paths.", len(snap.skipped), side))
	}
	return snap
}

func scanDirectories(dir string, mode fs.FileMode) error {
	return filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err == nil && d.IsDir() {
			return os.Chmod(path, mode)
		}
		return err
	})
}

func (s *securityReview) close() {
	if s.dbLock != nil {
		_ = s.dbLock.Close()
		s.dbLock = nil
	}
	if s.dir != "" {
		// Restore directory write permission solely for cleanup.
		_ = scanDirectories(s.dir, 0700)
		_ = os.RemoveAll(s.dir)
	}
}

func (s *securityReview) run(ctx context.Context) *shared.ReviewSecurity {
	if s.dir == "" {
		return &s.result
	}
	for _, r := range s.repos {
		if r.after == nil {
			continue
		}
		after := s.scan(ctx, r, r.after, "proposed")
		if after == nil {
			continue
		}
		s.result.Status = "complete"
		before := after
		if r.before != r.after {
			before = s.scan(ctx, r, r.before, "baseline")
		}
		s.result.Findings = append(s.result.Findings, compareTrivy(before, after)...)
		if before == nil || before.incomplete || after.incomplete {
			continue
		}
		// A patch can include removed text. Require positive evidence that
		// Trivy's secret analyzer processed each side that actually exists.
		for _, file := range r.files {
			path := strings.TrimPrefix(file.Path, r.rel+"/")
			if (file.Status == "A" || before.verified[path]) && (file.Status == "D" || after.verified[path]) {
				s.result.Verified = append(s.result.Verified, file.Path)
			}
		}
	}
	// Keep warnings before routine results if the response is bounded.
	slices.SortFunc(s.result.Findings, func(a, b shared.ReviewFinding) int {
		if order := scanImportance(a) - scanImportance(b); order != 0 {
			return order
		}
		return strings.Compare(a.ID, b.ID)
	})
	if len(s.result.Findings) > scanFindingLimit {
		s.skip("", "Too many findings to display. Counts are provisional.")
		s.result.Findings = s.result.Findings[:scanFindingLimit]
	}
	if s.result.Status == "complete" && len(s.result.Skipped) > 0 {
		s.result.Status = "partial"
		s.result.Verified = nil
		s.result.Findings = slices.DeleteFunc(s.result.Findings, func(f shared.ReviewFinding) bool { return f.Change == "Fixed" })
	}
	return &s.result
}

func scanImportance(f shared.ReviewFinding) int {
	switch {
	case f.Change == "Fixed":
		return 2
	case f.Change == "New" && (f.Type == "Secret" || f.Severity == "Critical"):
		return 0
	default:
		return 1
	}
}
