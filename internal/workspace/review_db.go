package workspace

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"golang.org/x/sys/unix"

	"agent-workbench/internal/shared"
)

// Readers lock the volume directory
// itself so exchanging its db subdirectory cannot change the lock identity.
func reviewDBLock(ctx context.Context, f *os.File, mode int) error {
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		err := unix.Flock(int(f.Fd()), mode|unix.LOCK_NB)
		if !errors.Is(err, unix.EWOULDBLOCK) {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(20 * time.Millisecond):
		}
	}
}

func openReviewDB(ctx context.Context, cache string) (*os.File, time.Time) {
	dir, err := os.OpenFile(cache, os.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW, 0)
	if err != nil {
		return nil, time.Time{}
	}
	lockCtx, cancel := context.WithTimeout(ctx, 250*time.Millisecond)
	defer cancel()
	if reviewDBLock(lockCtx, dir, unix.LOCK_SH) == nil {
		if date := reviewDBDate(cache); !date.IsZero() {
			return dir, date
		}
	}
	_ = dir.Close()
	return nil, time.Time{}
}

func reviewDBDate(cache string) time.Time {
	db := filepath.Join(cache, "db")
	if info, err := os.Lstat(db); err != nil || !info.IsDir() {
		return time.Time{}
	}
	if info, err := os.Lstat(filepath.Join(db, "trivy.db")); err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		return time.Time{}
	}
	path := filepath.Join(db, "metadata.json")
	if info, err := os.Lstat(path); err != nil || !info.Mode().IsRegular() || info.Size() > 64<<10 {
		return time.Time{}
	}
	data, err := os.ReadFile(path)
	var meta struct {
		Version   int
		UpdatedAt time.Time
	}
	if err != nil || json.Unmarshal(data, &meta) != nil || meta.Version != 2 {
		return time.Time{}
	}
	return meta.UpdatedAt
}

// RefreshReviewDB runs only in the one-shot downloader. It has no project
// mount or agent credentials. Trivy writes only into an unpublished directory.
func RefreshReviewDB(ctx context.Context) error {
	return refreshReviewDB(ctx, "/opt/review")
}

func refreshReviewDB(ctx context.Context, tools string) error {
	cache := filepath.Join(tools, "cache")
	dir, err := os.OpenFile(cache, os.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW, 0)
	if err != nil {
		return err
	}
	defer dir.Close()
	// A separate writer lock lets all scans continue during the download.
	writer, err := os.OpenFile(filepath.Join(cache, ".refresh.lock"), os.O_CREATE|os.O_RDWR|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0600)
	if err != nil {
		return err
	}
	defer writer.Close()
	if err := reviewDBLock(ctx, writer, unix.LOCK_EX); err != nil {
		return err
	}
	stage := filepath.Join(cache, ".staging")
	current := filepath.Join(cache, "db")
	retired := filepath.Join(cache, ".retired")
	// Recover an interrupted two-rename publication on shared storage
	// before removing the previous staging directory.
	if _, err := os.Lstat(retired); err == nil {
		if _, err := os.Lstat(current); os.IsNotExist(err) {
			if err := os.Rename(retired, current); err != nil {
				return err
			}
		} else if err != nil {
			return err
		} else if err := os.RemoveAll(retired); err != nil {
			return err
		}
	}
	// A killed updater may have left an incomplete download or a retired DB.
	if err := os.RemoveAll(stage); err != nil {
		return err
	}
	previous := reviewDBDate(cache)
	if !previous.IsZero() {
		now := time.Now().UTC()
		stamp, err := os.Lstat(filepath.Join(current, ".refreshed"))
		if err == nil && stamp.Mode().IsRegular() && !stamp.ModTime().After(now) && !stamp.ModTime().Before(now.Truncate(24*time.Hour)) {
			return nil
		}
	}
	if err := os.Mkdir(stage, 0700); err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	if err := downloadReviewDB(ctx, tools, stage); err != nil {
		return err
	}
	updated := reviewDBDate(stage)
	if updated.IsZero() || updated.Before(previous) {
		return errors.New("invalid or older Trivy database")
	}
	if err := verifyReviewDB(ctx, tools, stage); err != nil {
		return err
	}
	// Readers hold a shared lock through both sides of the comparison.
	if err := reviewDBLock(ctx, dir, unix.LOCK_EX); err != nil {
		return err
	}
	// Let new readers in before removing the retired database from staging.
	defer unix.Flock(int(dir.Fd()), unix.LOCK_UN)
	next := filepath.Join(stage, "db")
	marker, err := os.OpenFile(filepath.Join(next, ".refreshed"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	if err := marker.Close(); err != nil {
		return err
	}
	// The database and its metadata move together, even on interruption.
	if _, err := os.Lstat(current); os.IsNotExist(err) {
		return os.Rename(next, current)
	}
	err = unix.Renameat2(unix.AT_FDCWD, next, unix.AT_FDCWD, current, unix.RENAME_EXCHANGE)
	if !errors.Is(err, unix.EOPNOTSUPP) && !errors.Is(err, unix.EINVAL) && !errors.Is(err, unix.ENOSYS) {
		return err
	}
	// NFS may not implement RENAME_EXCHANGE. Keep the exclusive lock
	// while swapping directories and restore the last copy on failure.
	if err := os.Rename(current, retired); err != nil {
		return err
	}
	if err := os.Rename(next, current); err != nil {
		return errors.Join(err, os.Rename(retired, current))
	}
	return os.RemoveAll(retired)
}

func reviewDBCommand(ctx context.Context, tools, stage string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, filepath.Join(tools, "trivy"), args...)
	cmd.Dir = stage
	cmd.Env = []string{"HOME=" + stage, "TMPDIR=" + stage, "PATH=/nonexistent", "GOMAXPROCS=1", "GOMEMLIMIT=128MiB"}
	return cmd
}

func downloadReviewDB(ctx context.Context, tools, stage string) error {
	cmd := reviewDBCommand(ctx, tools, stage, "image", "--cache-dir", stage, "--download-db-only",
		"--disable-telemetry", "--skip-version-check", "--no-progress", "--config=", "--timeout", "7m")
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("Trivy database download failed: %w", err)
	}
	return nil
}

// A successful download alone does not prove the database can be opened by
// this scanner. Exercise a synthetic package lookup entirely offline.
func verifyReviewDB(ctx context.Context, tools, stage string) error {
	target := filepath.Join(stage, "probe")
	if err := os.Mkdir(target, 0700); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(target, "requirements.txt"), []byte("harbormaster-probe==1.0.0\n"), 0600); err != nil {
		return err
	}
	cmd := reviewDBCommand(ctx, tools, stage, "fs", "--cache-dir", stage, "--scanners", "vuln",
		"--offline-scan", "--skip-db-update", "--skip-java-db-update", "--skip-check-update", "--skip-version-check",
		"--disable-telemetry", "--config=", "--ignorefile=", "--no-progress", "--format", "json", "--list-all-pkgs=true", target)
	out := shared.NewCappedOutput(1 << 20)
	cmd.Stdout = out
	var report trivyReport
	if err := cmd.Run(); err != nil || out.Overflow || json.Unmarshal(out.Data, &report) != nil ||
		report.SchemaVersion != 2 || report.Trivy.Version != trivyVersion || report.ArtifactType != "filesystem" ||
		len(report.Results) != 1 || report.Results[0].Target != "requirements.txt" {
		return errors.New("Trivy database check failed")
	}
	return nil
}
