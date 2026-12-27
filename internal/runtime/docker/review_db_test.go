package docker

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/testutil"
)

func TestReviewDBSchedule(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		time.Sleep(17 * time.Hour)
		start := time.Now().UTC()
		var attempts []time.Duration
		go runReviewDBUpdates(ctx, func(context.Context) error {
			attempts = append(attempts, time.Since(start))
			if len(attempts) == 1 {
				return errors.New("registry unavailable")
			}
			return nil
		})
		synctest.Wait()
		time.Sleep(32 * time.Hour)
		cancel()
		synctest.Wait()
		time.Sleep(24 * time.Hour)
		if !slices.Equal(attempts, []time.Duration{0, time.Hour, 7 * time.Hour, 31 * time.Hour}) {
			t.Fatalf("expected startup, retry and UTC midnight refreshes, got %v", attempts)
		}
	})
}

func TestReviewDBDisabledWithoutProjectReader(t *testing.T) {
	for _, cfg := range []ControllerConfig{{}, {ProjectWorktrees: true, RequireVerified: true}} {
		c := Controller{cfg: cfg, reviewDBVolume: "test-cache"}
		c.MaintainReviewDB(t.Context())
	}
}

func TestReviewDBIsolation(t *testing.T) {
	for _, tc := range []struct {
		name, action              string
		foreign, failed, canceled bool
	}{
		{name: "update"},
		{name: "failed update", failed: true},
		{name: "shutdown", canceled: true},
		{name: "refuse foreign volume", foreign: true},
		{name: "scan", action: "security-scan"},
		{name: "scan without foreign volume", action: "security-scan", foreign: true},
		{name: "ordinary review", action: "approval-preview"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			var spec struct {
				Image, User     string
				Entrypoint, Env []string
				HostConfig      struct {
					NetworkMode                            string
					ReadonlyRootfs, Privileged, AutoRemove bool
					CapDrop, Binds                         []string
					Mounts                                 []struct {
						Type, Source, Target string
						ReadOnly             bool
						VolumeOptions        struct{ NoCopy bool }
					}
				}
			}
			var inspected, started, removed bool
			rpc := testutil.RoundTripFunc(func(r *http.Request) (*http.Response, error) {
				body := ""
				switch r.Method + " " + r.URL.RequestURI() {
				case "GET /volumes/test-cache":
					inspected = true
					labels := map[string]string{"workbench.purpose": "trivy-db-v2"}
					if tc.foreign {
						labels["workbench.project"] = "other-project"
					}
					data, _ := json.Marshal(volumeInfo{Name: "test-cache", Driver: "local", Labels: labels})
					body = string(data)
				case "POST /containers/create":
					if err := json.NewDecoder(r.Body).Decode(&spec); err != nil {
						t.Fatal(err)
					}
					if tc.action != "" {
						return nil, errors.New("stop after inspecting the reader")
					}
					body = `{"Id":"updater"}`
				case "POST /containers/updater/start":
					started = true
				case "POST /containers/updater/wait?condition=not-running":
					if tc.canceled {
						cancel()
						return nil, ctx.Err()
					}
					body = `{"StatusCode":0}`
					if tc.failed {
						body = `{"StatusCode":1}`
					}
				case "DELETE /containers/updater?force=1":
					removed = r.Context().Err() == nil
				default:
					t.Fatalf("unexpected Docker request %s %s", r.Method, r.URL)
				}
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
			})
			d := &Docker{Base: "http://docker", HTTP: &http.Client{Transport: rpc, Timeout: 35 * time.Second}}
			c := Controller{Docker: d, cfg: ControllerConfig{Image: "reader-image", Deployment: "test"}, reviewDBVolume: "test-cache"}
			reader := tc.action != ""
			if reader {
				in := shared.ProjectBrowseRequest{}
				in.Query.Review = &shared.WorktreeReviewRequest{Action: tc.action}
				_, _, _ = c.runProjectReader(ctx, "project", "checkout", "project-browse-read", in)
			} else {
				err := c.refreshReviewDB(ctx)
				if (err != nil) != (tc.foreign || tc.failed || tc.canceled) {
					t.Fatalf("unexpected refresh result %v", err)
				}
				if tc.foreign {
					if !inspected || spec.Image != "" {
						t.Fatal("foreign volume was not rejected before container creation")
					}
					return
				}
				if !started || !removed || d.HTTP.Timeout != 35*time.Second {
					t.Fatal("updater lifecycle or Docker client timeout changed")
				}
			}
			host := spec.HostConfig
			if spec.Image != "reader-image" || spec.User != "10001:10001" || len(spec.Env)+len(host.Binds) != 0 ||
				!host.ReadonlyRootfs || host.Privileged || !slices.Equal(host.CapDrop, []string{"ALL"}) {
				t.Fatalf("unexpected container privileges: %+v", spec)
			}
			mounts := host.Mounts
			if reader {
				if host.NetworkMode != "none" || len(mounts) == 0 || mounts[0].Source != "checkout" || !mounts[0].ReadOnly {
					t.Fatal("reader must stay offline and read-only")
				}
				mounts = mounts[1:]
			} else if host.NetworkMode != "bridge" || host.AutoRemove || !slices.Equal(spec.Entrypoint, []string{"/usr/local/bin/service", "refresh-review-db"}) {
				t.Fatal("invalid updater command or lifecycle")
			}
			if inspected != (tc.action != "approval-preview") {
				t.Fatalf("unexpected database lookup for %q", tc.action)
			}
			if tc.foreign || !inspected {
				if len(mounts) != 0 {
					t.Fatal("unexpected database mount")
				}
				return
			}
			if len(mounts) != 1 || mounts[0].Type != "volume" || mounts[0].Source != "test-cache" || mounts[0].Target != "/opt/review/cache" ||
				mounts[0].ReadOnly != reader || mounts[0].VolumeOptions.NoCopy != reader {
				t.Fatalf("invalid database mounts: %+v", mounts)
			}
		})
	}
}
