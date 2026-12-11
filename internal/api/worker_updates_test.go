package api

import (
	"context"
	"testing"

	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
)

func TestProjectMemberUpdatesOneWorker(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	ws := create(t, s, "worker-image")
	version := shared.WorkerImageVersion{Current: "v1", Target: "v1"}
	rt.onInspect = func(ctx context.Context, id string) (shared.Observation, error) {
		o, err := rt.inspectWorkspace(ctx, id)
		observed := version
		o.WorkerImage = &observed
		return o, err
	}
	rt.onStart = func(ctx context.Context, id string, spec protocol.WorkspaceSpec) (shared.Observation, error) {
		o, err := rt.startConfigured(ctx, id, spec)
		if err == nil && spec.UpdateImage {
			version.Current = version.Target
		}
		return o, err
	}
	s.cfg.ProjectTokens = map[string]string{"member": ws.ProjectID, "other": "other"}
	path := "/v1/workspaces/" + ws.ID
	post := func(token, action, body string, want int) {
		t.Helper()
		got := domainRequest(t, s, token, "POST", path+action, body)
		checkStatus(t, got, want)
	}
	key := `{"idempotency_key":"image"}`
	post("other", "/update", key, 404)
	post("other", "/update-preference", `{"enabled":true}`, 404)
	post("member", "/start", key, 200)
	version.Target = "v2"
	rt.jobs = 1
	post("member", "/update", key, 409)
	if rt.starts != 1 || version.Current != "v1" {
		t.Fatal("busy worker was updated")
	}
	rt.jobs = 0
	post("member", "/update", key, 200)
	post("member", "/update", key, 200)
	if rt.starts != 2 || version.Current != "v2" {
		t.Fatal("update did not restart exactly once")
	}
	post("member", "/update-preference", `{"enabled":true}`, 200)
	if rt.starts != 2 {
		t.Fatal("preference restarted worker")
	}
	post("member", "/stop", key, 200)
	version.Target = "v3"
	post("member", "/start", key, 200)
	if version.Current != "v3" {
		t.Fatal("start ignored user's saved update preference")
	}
	post("member", "/update-preference", `{"enabled":false}`, 200)
	post("member", "/stop", key, 200)
	version.Target = "v4"
	post("member", "/start", key, 200)
	if version.Current != "v3" {
		t.Fatal("worker updated after opting out")
	}
}
