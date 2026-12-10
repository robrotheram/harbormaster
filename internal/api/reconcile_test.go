package api

import (
	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
	"context"
	"errors"
	"testing"
)

type reconcilingRuntime struct {
	*embeddedRuntime
	reconciliations int
}

func (r *reconcilingRuntime) Reconcile(context.Context, string) error {
	r.reconciliations++
	return nil
}

func TestStartReadyWorkspaceReconcilesWithoutRestarting(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	reconciler := &reconcilingRuntime{embeddedRuntime: rt}
	s.Runtime = reconciler
	ws := create(t, s, "reconcile-existing")
	for i := 0; i < 2; i++ {
		w := request(t, s, "POST", "/v1/workspaces/"+ws.ID+"/start", `{"idempotency_key":"reconcile-start"}`)
		if w.Code != 200 {
			t.Fatalf("start failed: %d", w.Code)
		}
	}
	if rt.starts != 1 || reconciler.reconciliations != 1 {
		t.Fatal("ready workspace bypassed reconciliation or restarted")
	}
}

type disconnectedRuntime struct {
	*embeddedRuntime
	detached   bool
	wantPolicy bool
	applied    shared.ConnectionPolicy
	repairs    int
}

func (r *disconnectedRuntime) Inspect(ctx context.Context, id string) (shared.Observation, error) {
	o, err := r.embeddedRuntime.Inspect(ctx, id)
	if o.Running && r.detached {
		o.Ready = false
		o.StartupReason = protocol.WorkspaceNetworkUnreachable
		o.Activity = shared.Activity{}
	}
	return o, err
}

func (r *disconnectedRuntime) ConfigureConnections(_ context.Context, _ string, policy shared.ConnectionPolicy) error {
	if !r.wantPolicy {
		return errors.New("controller temporarily unavailable")
	}
	r.applied = policy
	return nil
}

func (r *disconnectedRuntime) Reconcile(context.Context, string) error {
	r.repairs++
	r.detached = false
	return nil
}

func TestReconcileRecoversDetachedWorkerWithItsSavedPolicy(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	ws := create(t, s, "detached")
	stopped := create(t, s, "stay-stopped")
	if w := request(t, s, "POST", "/v1/workspaces/"+ws.ID+"/start", `{"idempotency_key":"start-once"}`); w.Code != 200 {
		t.Fatal(w.Body)
	}
	if w := request(t, s, "POST", "/v1/workspaces/"+ws.ID+"/settings", `{"idle_timeout_minutes":60,"connections":{"mode":"allowlist","destinations":["registry.npmjs.org:443"]}}`); w.Code != 200 {
		t.Fatal(w.Body)
	}
	recovered := &disconnectedRuntime{embeddedRuntime: rt, detached: true}
	s.Runtime = recovered
	s.Reconcile(t.Context())
	if recovered.repairs != 0 {
		t.Fatal("reconnected without restoring saved policy")
	}
	recovered.wantPolicy = true
	s.Reconcile(t.Context())
	s.Reconcile(t.Context())
	got, err := s.Store.Workspace(t.Context(), ws.ID)
	if err != nil || !got.Ready || got.State != "READY" || got.StartupReason != "" || recovered.repairs != 1 || !recovered.applied.Allows("registry.npmjs.org:443") {
		t.Fatal("network recovery failed", got.State, recovered.applied, err)
	}
	if rt.starts != 1 || rt.managers[stopped.ID] != nil {
		t.Fatal("recovery started a worker")
	}
}
