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
	"golang.org/x/sys/unix"
)

func (m *Manager) editWorktreeFile(w http.ResponseWriter, ctx context.Context, id string, req shared.WorktreeReviewRequest) {
	if m.readOnlyProject || m.project == nil || !shared.ValidID(id) || !strings.HasPrefix(id, "work_") || !req.FileMutation() || !req.Valid() || !reviewableProjectPath(req.Path) {
		shared.Error(w, 400, "INVALID_REQUEST")
		return
	}
	err := withProjectLock(ctx, m.project, func() error {
		task := filepath.Join("worktrees", id)
		repo, path := "", req.Path
		for _, configured := range m.cfg.Repositories {
			rel := m.repositoryDirectory(configured.Name)
			if name, ok := strings.CutPrefix(req.Path, rel+"/"); ok {
				if !reviewableProjectPath(name) {
					return errReviewUnavailable
				}
				repo, path = rel, name
				break
			}
		}
		linked := filepath.Join(task, repo)
		if err := validateLinkedCheckout(m.project, filepath.Join("main", repo), linked); err != nil {
			return err
		}
		// Only create directories below the validated, existing checkout.
		// Both traversals refuse symlinks, even within the project.
		root, err := openCheckoutDirectory(m.project, linked)
		if err != nil {
			return err
		}
		defer root.Close()
		dir, err := openProjectDirectory(root, filepath.Dir(path), req.Action == "create")
		if errors.Is(err, os.ErrNotExist) {
			return errReviewChanged
		}
		if err != nil {
			return err
		}
		defer dir.Close()
		return mutateWorktreeFile(ctx, dir, filepath.Base(path), req)
	})
	if errors.Is(err, errReviewChanged) {
		shared.Error(w, 409, "WORKTREE_REVIEW_CHANGED")
		return
	}
	if err != nil {
		shared.Error(w, 409, "WORKTREE_EDIT_UNAVAILABLE")
		return
	}
	version := req.Version
	if req.Action != "delete" {
		version = fmt.Sprintf("%x", sha256.Sum256([]byte(req.Message)))
	}
	shared.JSON(w, 200, shared.RepositoryView{Review: &shared.WorktreeReview{Version: version}})
}

func worktreeOriginal(dir *os.File, name string, req shared.WorktreeReviewRequest) (os.FileInfo, error) {
	f, err := openReviewChild(dir, name)
	if errors.Is(err, os.ErrNotExist) {
		return nil, errReviewChanged
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	limit := shared.WorktreeEditLimit
	if req.Action == "delete" {
		limit = shared.FileReviewLimit
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > int64(limit) {
		return nil, errReviewUnavailable
	}
	data, err := io.ReadAll(io.LimitReader(f, int64(limit)+1))
	if err != nil || len(data) > limit || req.Action == "edit" && (!utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0) {
		return nil, errReviewUnavailable
	}
	if fmt.Sprintf("%x", sha256.Sum256(data)) != req.Version {
		return nil, errReviewChanged
	}
	return info, nil
}

func mutateWorktreeFile(ctx context.Context, dir *os.File, name string, req shared.WorktreeReviewRequest) error {
	var original os.FileInfo
	mode := os.FileMode(0644)
	if req.Action != "create" {
		var err error
		original, err = worktreeOriginal(dir, name, req)
		if err != nil {
			return err
		}
		mode = original.Mode().Perm()
	}

	fd := int(dir.Fd())
	var tmp string
	if req.Action != "delete" {
		tmp = shared.NewID(".edit-")
		tempFD, err := unix.Openat(fd, tmp, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0600)
		if err != nil {
			return err
		}
		defer unix.Unlinkat(fd, tmp, 0)
		out := os.NewFile(uintptr(tempFD), tmp)
		_, writeErr := out.WriteString(req.Message)
		if err := errors.Join(writeErr, out.Chmod(mode), out.Sync(), out.Close()); err != nil {
			return err
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if req.Action == "create" {
		// Publish the complete file atomically, without replacing any destination.
		err := unix.Linkat(fd, tmp, fd, name, 0)
		if errors.Is(err, os.ErrExist) {
			return errReviewChanged
		}
		return err
	}
	// Dashboard writers share the lock. Also reject an out-of-band
	// replacement or modification while reading or preparing the file.
	current, err := openReviewChild(dir, name)
	if err != nil {
		return errReviewChanged
	}
	defer current.Close()
	info, err := current.Stat()
	if err != nil || !os.SameFile(original, info) || info.Mode() != original.Mode() || info.Size() != original.Size() || !info.ModTime().Equal(original.ModTime()) {
		return errReviewChanged
	}
	if req.Action == "delete" {
		return unix.Unlinkat(fd, name, 0)
	}
	return unix.Renameat(fd, tmp, fd, name)
}
