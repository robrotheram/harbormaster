package workspace

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"agent-workbench/internal/shared"
)

func (m *Manager) editWorktreeFile(w http.ResponseWriter, ctx context.Context, id string, req shared.WorktreeReviewRequest) {
	if m.readOnlyProject || m.project == nil || !shared.ValidID(id) || !strings.HasPrefix(id, "work_") || !req.Valid() || !reviewableProjectPath(req.Path) {
		shared.Error(w, 400, "INVALID_REQUEST")
		return
	}
	err := withProjectLock(ctx, m.project, func() error {
		task := filepath.Join("worktrees", id)
		repo := ""
		for _, configured := range m.cfg.Repositories {
			rel := m.repositoryDirectory(configured.Name)
			if name, ok := strings.CutPrefix(req.Path, rel+"/"); ok {
				if !reviewableProjectPath(name) {
					return errReviewUnavailable
				}
				repo = rel
				break
			}
		}
		if err := validateLinkedCheckout(m.project, filepath.Join("main", repo), filepath.Join(task, repo)); err != nil {
			return err
		}
		// Pin the parent directory by descriptor. The traversal refuses
		// symlinks even if they point somewhere inside this project.
		dir, err := openCheckoutDirectory(m.project, filepath.Join(task, filepath.Dir(req.Path)))
		if err != nil {
			return err
		}
		defer dir.Close()
		return replaceWorktreeText(ctx, dir, filepath.Base(req.Path), req.Version, req.Message)
	})
	if errors.Is(err, errReviewChanged) {
		shared.Error(w, 409, "WORKTREE_REVIEW_CHANGED")
		return
	}
	if err != nil {
		shared.Error(w, 409, "WORKTREE_EDIT_UNAVAILABLE")
		return
	}
	shared.JSON(w, 200, shared.RepositoryView{Review: &shared.WorktreeReview{
		Version: fmt.Sprintf("%x", sha256.Sum256([]byte(req.Message))),
	}})
}

func replaceWorktreeText(ctx context.Context, dir *os.Root, name, original, replacement string) error {
	f, err := openReviewFile(dir, name)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > shared.WorktreeEditLimit {
		return errReviewUnavailable
	}
	data, err := io.ReadAll(io.LimitReader(f, shared.WorktreeEditLimit+1))
	if err != nil || len(data) > shared.WorktreeEditLimit || !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
		return errReviewUnavailable
	}
	if fmt.Sprintf("%x", sha256.Sum256(data)) != original {
		return errReviewChanged
	}
	tmp := shared.NewID(".edit-")
	out, err := dir.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer dir.Remove(tmp)
	_, writeErr := out.WriteString(replacement)
	if err := errors.Join(writeErr, out.Chmod(info.Mode().Perm()), out.Sync(), out.Close()); err != nil {
		return err
	}
	// Other dashboard writers share the lock. Also reject an out-of-band
	// replacement or modification while constructing the new file.
	current, err := dir.Lstat(name)
	if err != nil || !os.SameFile(info, current) || current.Mode() != info.Mode() || current.Size() != info.Size() || !current.ModTime().Equal(info.ModTime()) {
		return errReviewChanged
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return dir.Rename(tmp, name)
}
