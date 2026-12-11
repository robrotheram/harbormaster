package workspace

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// Each review reads through private Git metadata so repository configuration
// and attributes cannot select a filter, diff helper, or merge driver.
type reviewSession struct {
	temp     string
	readOnly bool
	repos    map[string]reviewRepository
	objects  map[string]string
}
type reviewRepository struct{ gitDir, index string }
type reviewSessionKey struct{}

func withReviewSession(ctx context.Context, readOnly bool, run func(context.Context)) error {
	temp, err := os.MkdirTemp("", "harbormaster-review-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(temp)
	session := &reviewSession{temp: temp, readOnly: readOnly, repos: map[string]reviewRepository{}, objects: map[string]string{}}
	run(context.WithValue(ctx, reviewSessionKey{}, session))
	return nil
}
func reviewTemp(ctx context.Context, fallback string) string {
	if s, ok := ctx.Value(reviewSessionKey{}).(*reviewSession); ok {
		return s.temp
	}
	return fallback
}

func (s *reviewSession) repository(ctx context.Context, dir string) (reviewRepository, error) {
	if repo, ok := s.repos[dir]; ok {
		return repo, nil
	}
	out, err := workspaceGit(ctx, dir, nil, 8192, "--git-dir=.git", "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--show-object-format")
	if err != nil || out.Overflow {
		return reviewRepository{}, errReviewUnavailable
	}
	lines := strings.Split(strings.TrimSuffix(string(out.Data), "\n"), "\n")
	if len(lines) != 3 || !filepath.IsAbs(lines[0]) || !filepath.IsAbs(lines[1]) || (lines[2] != "sha1" && lines[2] != "sha256") {
		return reviewRepository{}, errReviewUnavailable
	}
	actual, common := lines[0], lines[1]
	private, err := os.MkdirTemp(s.temp, "git-")
	if err != nil {
		return reviewRepository{}, err
	}
	objects := filepath.Join(common, "objects")
	if s.readOnly {
		if temp, ok := s.objects[common]; ok {
			objects = temp
		} else {
			temp, err := os.MkdirTemp(s.temp, "objects-")
			if err != nil {
				return reviewRepository{}, err
			}
			if err = os.Mkdir(filepath.Join(temp, "info"), 0700); err != nil {
				return reviewRepository{}, err
			}
			if err = os.WriteFile(filepath.Join(temp, "info", "alternates"), []byte(objects+"\n"), 0600); err != nil {
				return reviewRepository{}, err
			}
			s.objects[common] = temp
			objects = temp
		}
	}
	head, err := os.Open(filepath.Join(actual, "HEAD"))
	if err != nil {
		return reviewRepository{}, err
	}
	defer head.Close()
	value, err := io.ReadAll(io.LimitReader(head, 4097))
	if err != nil || len(value) > 4096 {
		return reviewRepository{}, errReviewUnavailable
	}
	if err = os.WriteFile(filepath.Join(private, "HEAD"), value, 0600); err != nil {
		return reviewRepository{}, err
	}
	for name, src := range map[string]string{"refs": filepath.Join(common, "refs"), "packed-refs": filepath.Join(common, "packed-refs"), "shallow": filepath.Join(common, "shallow"), "objects": objects} {
		if name == "shallow" {
			if _, err := os.Stat(src); os.IsNotExist(err) {
				continue
			}
		}
		if err = os.Symlink(src, filepath.Join(private, name)); err != nil {
			return reviewRepository{}, err
		}
	}
	config := "[core]\nrepositoryformatversion=0\n"
	if lines[2] == "sha256" {
		config = "[core]\nrepositoryformatversion=1\n[extensions]\nobjectformat=sha256\n"
	}
	if err = os.WriteFile(filepath.Join(private, "config"), []byte(config), 0600); err != nil {
		return reviewRepository{}, err
	}
	if err = os.Mkdir(filepath.Join(private, "info"), 0700); err != nil {
		return reviewRepository{}, err
	}
	if err = os.Symlink(filepath.Join(common, "info", "exclude"), filepath.Join(private, "info", "exclude")); err != nil {
		return reviewRepository{}, err
	}
	if err = setReviewAttributes(private); err != nil {
		return reviewRepository{}, err
	}
	index := filepath.Join(actual, "index")
	if s.readOnly {
		src, err := os.Open(index)
		index = filepath.Join(private, "index")
		if err == nil {
			defer src.Close()
			dst, err := os.OpenFile(index, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
			if err != nil {
				return reviewRepository{}, err
			}
			_, copyErr := io.Copy(dst, src)
			if err := errors.Join(copyErr, dst.Close()); err != nil {
				return reviewRepository{}, err
			}
		} else if !os.IsNotExist(err) {
			return reviewRepository{}, err
		}
	}
	repo := reviewRepository{gitDir: private, index: index}
	s.repos[dir] = repo
	return repo, nil
}

func setReviewAttributes(dir string) error {
	if err := os.MkdirAll(filepath.Join(dir, "info"), 0700); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "info", "attributes"), []byte("* !filter !diff !merge !text !ident !working-tree-encoding !eol !crlf\n"), 0600)
}
