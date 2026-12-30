package workspace

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// Stand in for the binary, including a real child process environment and
// directories. Never contact a registry in the ordinary test suite.
func reviewDBFixture(t *testing.T) (string, string) {
	t.Helper()
	tools := testTrivy(t, `
[ "$2" = --cache-dir ] && [ "$3" = "$PWD" ] && [ "$HOME" = "$PWD" ] && [ "$TMPDIR" = "$PWD" ]
[ "$PATH" = /nonexistent ] && [ -z "${WORKSPACE_TOKEN-}" ] && [ -z "${TRIVY_CONFIG-}" ]
case "$PWD" in */cache/.staging) ;; *) exit 12 ;; esac
read -r mode < ../mode
case "$1" in
  image)
    case "$*" in *--download-db-only*--disable-telemetry*--config=*) ;; *) exit 13 ;; esac
    printf 'download\n' >> ../runs
    /bin/mkdir db
    printf '%s' "$mode" > db/trivy.db
    date=2024-05-03
    case "$mode" in
      failure) exit 1 ;;
      empty) : > db/trivy.db ;;
      bad-metadata) printf '%s' '{}' > db/metadata.json; exit 0 ;;
      old) date=2024-05-01 ;;
      initial) date=2024-05-02 ;;
    esac
    printf '{"Version":2,"UpdatedAt":"%sT00:00:00Z"}' "$date" > db/metadata.json ;;
  fs)
    case "$*" in *'--scanners vuln'*'--offline-scan'*'--skip-db-update'*'--skip-check-update'*) ;; *) exit 14 ;; esac
    [ -s probe/requirements.txt ]
    [ "$mode" != broken ] || exit 1
    printf '%s' '{"SchemaVersion":2,"ArtifactType":"filesystem","Trivy":{"Version":"0.76.2"},"Results":[{"Target":"requirements.txt"}]}'
    printf '%s' "$mode" > ../verified ;;
  *) exit 15 ;;
esac
`, false)
	cache := filepath.Join(tools, "cache")
	if err := os.Mkdir(cache, 0700); err != nil {
		t.Fatal(err)
	}
	writeReviewFile(t, cache, "mode", "initial\n")
	return tools, cache
}

func TestReviewDBDailyRefresh(t *testing.T) {
	t.Setenv("WORKSPACE_TOKEN", "never-inherit")
	t.Setenv("TRIVY_CONFIG", "never-inherit")
	tools, cache := reviewDBFixture(t)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	done := make(chan error, 2)
	for range 2 {
		go func() { done <- refreshReviewDB(ctx, tools) }()
	}
	for range 2 {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	if runs, err := os.ReadFile(filepath.Join(cache, "runs")); err != nil || string(runs) != "download\n" {
		t.Fatal("concurrent updaters downloaded the same database", err, string(runs))
	}
	s := newSecurityReview(ctx, tools)
	if s.dbLock == nil || len(s.result.Skipped) != 1 || !strings.Contains(s.result.Skipped[0], "seven days") {
		t.Fatalf("a successful refresh does not make old advisory data current: %+v", s.result)
	}
	s.close()
	// A stale or future local timestamp must never block today's refresh.
	stamp := filepath.Join(cache, "db", ".refreshed")
	for _, delta := range []time.Duration{-24 * time.Hour, 24 * time.Hour} {
		date := time.Now().Add(delta)
		if err := os.Chtimes(stamp, date, date); err != nil {
			t.Fatal(err)
		}
		writeReviewFile(t, cache, "mode", "new\n")
		if err := refreshReviewDB(ctx, tools); err != nil {
			t.Fatal(err)
		}
	}
	if runs, err := os.ReadFile(filepath.Join(cache, "runs")); err != nil || strings.Count(string(runs), "download") != 3 {
		t.Fatal(err, string(runs))
	}
}

func TestReviewDBFailedRefreshPreservesLastGood(t *testing.T) {
	t.Parallel()
	tools, cache := reviewDBFixture(t)
	if err := refreshReviewDB(t.Context(), tools); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(cache, "db", ".refreshed")); err != nil {
		t.Fatal(err)
	}
	initial := reviewDBDate(cache)
	for _, mode := range []string{"failure", "empty", "bad-metadata", "broken", "old"} {
		writeReviewFile(t, cache, "mode", mode+"\n")
		if err := refreshReviewDB(t.Context(), tools); err == nil {
			t.Fatal("accepted invalid refresh", mode)
		}
		body, err := os.ReadFile(filepath.Join(cache, "db", "trivy.db"))
		if err != nil || string(body) != "initial" || !initial.Equal(reviewDBDate(cache)) {
			t.Fatal("changed published DB", mode, err)
		}
		if _, err := os.Stat(filepath.Join(cache, ".staging")); !os.IsNotExist(err) {
			t.Fatal("left staged files after a failed download", err)
		}
	}
	// Simulate an interrupted refresh leaving a staging directory.
	if err := os.Mkdir(filepath.Join(cache, ".staging"), 0700); err != nil {
		t.Fatal(err)
	}
	writeReviewFile(t, cache, "mode", "restored\n")
	if err := refreshReviewDB(t.Context(), tools); err != nil || !reviewDBDate(cache).After(initial) {
		t.Fatal("next refresh failed to recover", err)
	}
}

func TestReviewDBPublicationWaitsForReaders(t *testing.T) {
	t.Parallel()
	tools, cache := reviewDBFixture(t)
	if err := refreshReviewDB(t.Context(), tools); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(cache, "db", ".refreshed")); err != nil {
		t.Fatal(err)
	}
	reader := newSecurityReview(t.Context(), tools)
	defer reader.close()
	initial := reviewDBDate(cache)
	if reader.dbLock == nil {
		t.Fatal("database not pinned")
	}
	probe, err := os.Open(cache)
	if err != nil {
		t.Fatal(err)
	}
	defer probe.Close()
	if err := unix.Flock(int(probe.Fd()), unix.LOCK_EX|unix.LOCK_NB); !errors.Is(err, unix.EWOULDBLOCK) {
		t.Fatal("database publication should be blocked", err)
	}
	writeReviewFile(t, cache, "mode", "next\n")
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- refreshReviewDB(ctx, tools) }()
	for {
		if verified, _ := os.ReadFile(filepath.Join(cache, "verified")); string(verified) == "next" {
			break
		}
		select {
		case err := <-done:
			t.Fatal("updater stopped before verifying the next database", err)
		case <-ctx.Done():
			t.Fatal("reader blocked download", ctx.Err())
		case <-time.After(5 * time.Millisecond):
		}
	}
	if !initial.Equal(reviewDBDate(cache)) {
		t.Fatal("reader observed a different database")
	}
	reader.close()
	if err := <-done; err != nil || !reviewDBDate(cache).After(initial) {
		t.Fatal("refresh failed to publish after reader finished", err)
	}
}

func TestReviewDBMissingOrLinkedUsesEmbeddedChecks(t *testing.T) {
	t.Parallel()
	tools := testTrivy(t, `
case "$*" in *'--scanners misconfig,secret'*'--offline-scan'*'--skip-db-update'*'--skip-check-update'*) ;; *) exit 1 ;; esac
[ "$3" = "$PWD/cache" ] || exit 1
printf '%s' '{"SchemaVersion":2,"ArtifactType":"filesystem","Trivy":{"Version":"0.76.2"}}'
`, false)
	for _, linked := range []bool{false, true} {
		if linked {
			other := testTrivy(t, "", true)
			if err := os.Symlink(filepath.Join(other, "cache"), filepath.Join(tools, "cache")); err != nil {
				t.Fatal(err)
			}
			if err := refreshReviewDB(t.Context(), tools); err == nil {
				t.Fatal("followed linked cache root")
			}
		}
		s := newSecurityReview(t.Context(), tools)
		defer s.close()
		tree := &scanTree{dir: t.TempDir()}
		s.repos = []securityRepository{{before: tree, after: tree}}
		if got := s.run(t.Context()); got.Status != "partial" || len(got.Skipped) != 1 || !strings.Contains(got.Skipped[0], "Dependency checks unavailable") {
			t.Fatal(got)
		}
	}
}

func TestReviewDBRecoversInterruptedSharedVolumeSwap(t *testing.T) {
	t.Parallel()
	tools, cache := reviewDBFixture(t)
	if err := refreshReviewDB(t.Context(), tools); err != nil {
		t.Fatal(err)
	}
	initial := reviewDBDate(cache)
	if err := os.Rename(filepath.Join(cache, "db"), filepath.Join(cache, ".retired")); err != nil {
		t.Fatal(err)
	}
	if err := refreshReviewDB(t.Context(), tools); err != nil || !initial.Equal(reviewDBDate(cache)) {
		t.Fatal(err)
	}
}
