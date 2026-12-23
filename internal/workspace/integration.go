package workspace

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"strings"

	"agent-workbench/internal/shared"
	"golang.org/x/sys/unix"
)

// An integration receipt is descriptive only. It can never authorize a
// publication or decide which changes to skip. Git ancestry and a new
// whole-candidate version check are authoritative on every retry.
type integrationReceipt struct {
	Branch string `json:"branch,omitempty"`
	Before string `json:"before"`
	After  string `json:"after"`
}

func (r integrationReceipt) reconcile(main reviewGit, repo *shared.WorktreeRepository) {
	if r.Before == "" || r.Branch != "" && repo.Branch != r.Branch {
		return
	}
	repo.ExpectedHead = r.Before
	if repo.Target == r.After {
		repo.IntegratedHead = r.After
	} else if repo.Target != r.Before {
		if _, err := main.run(nil, 0, "merge-base", "--is-ancestor", r.After, repo.Target); err == nil {
			repo.IntegratedHead = r.After
		}
	}
}

func readIntegration(root *os.Root, id string) (map[string]integrationReceipt, error) {
	f, err := root.OpenFile(".integration-"+id+".json", os.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > 16<<10 {
		return nil, errReviewUnavailable
	}
	data, err := io.ReadAll(io.LimitReader(f, 16<<10))
	var records map[string]integrationReceipt
	if err != nil || json.Unmarshal(data, &records) != nil {
		return nil, errReviewUnavailable
	}
	for _, r := range records {
		for _, head := range []string{r.Before, r.After} {
			if b, err := hex.DecodeString(head); err != nil || len(b) != 20 && len(b) != 32 {
				return nil, errReviewUnavailable
			}
		}
	}
	return records, nil
}

// Publish the expected and resulting heads atomically before advancing Main.
// A crash between git merge and its acknowledgement cannot erase the result.
func writeIntegration(root *os.Root, id string, records map[string]integrationReceipt) error {
	tmp := shared.NewID(".integration-")
	f, err := root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer root.Remove(tmp)
	if err := errors.Join(json.NewEncoder(f).Encode(records), f.Sync(), f.Close()); err != nil {
		return err
	}
	return root.Rename(tmp, ".integration-"+id+".json")
}

func (m *Manager) integrateRepositories(id, message string, plans []approvalRepository, rows []shared.WorktreeRepository) error {
	records := make(map[string]integrationReceipt)
	for _, row := range rows {
		if !row.Pending && row.IntegratedHead != "" {
			records[row.Name] = integrationReceipt{Branch: row.Branch, Before: row.ExpectedHead, After: row.IntegratedHead}
		}
	}
	for _, p := range plans {
		head := p.head
		if len(p.changed) > 0 {
			var err error
			head, err = p.task.commitReviewed(p.ref, p.head, p.tree, reviewMessage(message, p.changed), p.changed)
			if err != nil {
				return err
			}
		}
		next, err := p.main.prepareMerge(p.target, head)
		if err != nil {
			return err
		}
		records[rows[p.index].Name] = integrationReceipt{Branch: rows[p.index].Branch, Before: p.target, After: next}
	}
	if err := writeIntegration(m.project, id, records); err != nil {
		return err
	}
	for _, p := range plans {
		row := &rows[p.index]
		record := records[row.Name]
		if err := p.publish(record.After); err != nil {
			return err
		}
		row.ExpectedHead, row.IntegratedHead, row.Pending = record.Before, record.After, false
	}
	return nil
}

// A non-current target is advanced by compare-and-swap. Never switch the
// shared checkout, follow symbolic aliases, or invalidate another worktree.
func (p approvalRepository) checkTarget() error {
	if !p.alternate {
		// The private review session copies HEAD. Check the live checkout as
		// well, even when the new branch still points to the same commit.
		ref, err := workspaceGit(p.main.ctx, p.main.dir, nil, 4096, "--git-dir=.git", "symbolic-ref", "--no-recurse", "HEAD")
		if err != nil || ref.Overflow || strings.TrimSuffix(string(ref.Data), "\n") != p.targetRef {
			return errReviewChanged
		}
		return p.main.checkMergeTarget(p.target)
	}
	out, err := workspaceGit(p.main.ctx, p.main.dir, nil, 256<<10, "--git-dir=.git", "worktree", "list", "--porcelain", "-z")
	if err != nil || out.Overflow {
		return errReviewUnavailable
	}
	for _, line := range strings.Split(string(out.Data), "\x00") {
		if line == "branch "+p.targetRef {
			return errReviewChanged
		}
	}
	if _, err := p.main.value("symbolic-ref", "-q", p.targetRef); err == nil {
		return errReviewChanged
	}
	if head, err := p.main.value("rev-parse", "--verify", p.targetRef); err != nil || head != p.target {
		return errReviewChanged
	}
	return nil
}

func (p approvalRepository) publish(next string) error {
	if err := p.checkTarget(); err != nil {
		return err
	}
	if !p.alternate {
		return p.main.publishMerge(p.target, next)
	}
	if _, err := p.main.run(nil, 0, "update-ref", "--no-deref", p.targetRef, next, p.target); err != nil {
		return errReviewChanged
	}
	return nil
}
