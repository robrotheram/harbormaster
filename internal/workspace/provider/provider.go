// Package provider prepares the locked native agent for a single-provider worker.
package provider

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
)

const (
	cache    = "/opt/provider-cache"
	lockfile = "/opt/package-lock.json"
)

type bundle struct {
	url, digest string
	files       map[string]string // exact tar member name to executable basename
}

func lockedPackage(path, name, arch string) (bundle, error) {
	var cpu, target string
	switch arch {
	case "amd64":
		cpu, target = "x64", "x86_64"
	case "arm64":
		cpu, target = "arm64", "aarch64"
	default:
		return bundle{}, fmt.Errorf("unsupported worker architecture %q", arch)
	}
	var key string
	files := make(map[string]string)
	switch name {
	case "codex":
		key = "@openai/codex-linux-" + cpu
		for _, cli := range []string{"codex", "codex-code-mode-host"} {
			files["package/vendor/"+target+"-unknown-linux-musl/bin/"+cli] = cli
		}
	case "claude":
		key = "@anthropic-ai/claude-code-linux-" + cpu + "-musl"
		files["package/claude"] = "claude"
	default:
		return bundle{}, errors.New("WORKSPACE_AGENT must be codex or claude")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return bundle{}, err
	}
	var lock struct {
		Packages map[string]struct{ Resolved, Integrity string }
	}
	if err := json.Unmarshal(data, &lock); err != nil {
		return bundle{}, err
	}
	entry := lock.Packages["node_modules/"+key]
	hash, ok := strings.CutPrefix(entry.Integrity, "sha512-")
	digest, err := base64.StdEncoding.DecodeString(hash)
	if !ok || err != nil || len(digest) != sha512.Size || !strings.HasPrefix(entry.Resolved, "https://registry.npmjs.org/") {
		return bundle{}, fmt.Errorf("invalid provider lock entry for %s", key)
	}
	return bundle{entry.Resolved, hex.EncodeToString(digest), files}, nil
}

// LinkCommands creates the image's immutable links. The Docker controller
// checks /opt/<provider>/<provider> before starting an installer.
func LinkCommands() error {
	for _, name := range []string{"codex", "claude"} {
		p, err := lockedPackage(lockfile, name, runtime.GOARCH)
		if err != nil {
			return err
		}
		root := filepath.Join("/opt", name)
		if err := os.Symlink(filepath.Join(cache, p.digest), root); err != nil {
			return err
		}
		for _, cli := range p.files {
			if err := os.Symlink(filepath.Join(root, cli), filepath.Join("/usr/local/bin", cli)); err != nil {
				return err
			}
		}
	}
	return nil
}

// Ensure also serves standalone runs with a writable cache. A populated
// read-only mount needs neither a lock file write nor network access.
func Ensure(ctx context.Context, name string) error {
	p, err := lockedPackage(lockfile, name, runtime.GOARCH)
	if err != nil {
		return err
	}
	return p.install(ctx, cache)
}

func (p bundle) ready(target string) bool {
	for _, cli := range p.files {
		info, err := os.Lstat(filepath.Join(target, cli))
		if err != nil || !info.Mode().IsRegular() || info.Mode()&0111 == 0 {
			return false
		}
	}
	return true
}

func (p bundle) install(ctx context.Context, dir string) error {
	target := filepath.Join(dir, p.digest)
	if p.ready(target) {
		return nil
	}
	lock, err := os.OpenFile(filepath.Join(dir, ".lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	for {
		err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if err == nil {
			break
		}
		if !errors.Is(err, syscall.EWOULDBLOCK) {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
	if p.ready(target) {
		return nil
	}
	// Any staging directories left under the exclusive lock are from a
	// previous initializer that was killed before publishing its files.
	stale, err := filepath.Glob(filepath.Join(dir, ".install-*"))
	if err != nil {
		return err
	}
	for _, path := range stale {
		if err := os.RemoveAll(path); err != nil {
			return err
		}
	}
	tmp, err := os.MkdirTemp(dir, ".install-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	archive, err := os.Create(filepath.Join(tmp, "package.tgz"))
	if err != nil {
		return err
	}
	defer archive.Close()
	if err := p.download(ctx, archive); err != nil {
		return err
	}
	if _, err := archive.Seek(0, io.SeekStart); err != nil {
		return err
	}
	stage := filepath.Join(tmp, "bin")
	if err := os.Mkdir(stage, 0755); err != nil {
		return err
	}
	if err := p.extract(archive, stage); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return os.Rename(stage, target)
}

func (p bundle) download(ctx context.Context, archive io.Writer) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.url, nil)
	if err != nil {
		return err
	}
	client := http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("provider download returned %s", resp.Status)
	}
	hash := sha512.New()
	if _, err := io.Copy(io.MultiWriter(archive, hash), io.LimitReader(resp.Body, 512<<20)); err != nil {
		return err
	}
	if hex.EncodeToString(hash.Sum(nil)) != p.digest {
		return errors.New("provider checksum mismatch")
	}
	return nil
}

func (p bundle) extract(archive io.Reader, stage string) error {
	gz, err := gzip.NewReader(archive)
	if err != nil {
		return err
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	for {
		h, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		cli, ok := p.files[h.Name]
		if !ok || h.Typeflag != tar.TypeReg {
			continue
		}
		out, err := os.OpenFile(filepath.Join(stage, cli), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0755)
		if err != nil {
			return err
		}
		_, copyErr := io.Copy(out, tr)
		if err := errors.Join(copyErr, out.Close()); err != nil {
			return err
		}
	}
	if !p.ready(stage) {
		return errors.New("incomplete provider package")
	}
	return nil
}
