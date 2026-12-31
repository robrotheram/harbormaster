package workspacesvc

import (
	"context"
	"testing"
	"time"

	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
)

type dispatchRuntime struct {
	protocol.Runtime
	observation                             shared.Observation
	inspections, reconciles, configurations int
}

func (r *dispatchRuntime) Inspect(context.Context, string) (shared.Observation, error) {
	r.inspections++
	return r.observation, nil
}

func (r *dispatchRuntime) Reconcile(context.Context, string) error {
	r.reconciles++
	return nil
}

func (r *dispatchRuntime) ConfigureConnections(context.Context, string, shared.ConnectionPolicy) error {
	r.configurations++
	return nil
}

type dispatchStore struct {
	Repository
	saved shared.Workspace
}

func (s *dispatchStore) Save(_ context.Context, w shared.Workspace) error {
	s.saved = w
	return nil
}

func TestStartForDispatchUsesOneLiveObservation(t *testing.T) {
	t.Parallel()
	now := time.Now().UTC()
	for _, tc := range []struct {
		name                         string
		active                       int
		unknown, retry, drift, ready bool
	}{
		{name: "idle", ready: true},
		{name: "busy", active: 1},
		{name: "lost acknowledgement", active: 1, retry: true, ready: true},
		{name: "unknown activity", unknown: true, retry: true},
		{name: "connection mode changed", drift: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rt := &dispatchRuntime{observation: shared.Observation{Running: true, Ready: true, Activity: shared.Activity{
				Known: !tc.unknown, ActiveRuns: tc.active, LastActivity: now.Add(-time.Hour),
			}}}
			if tc.drift {
				rt.observation.ConnectionMode = "open"
			}
			store := &dispatchStore{}
			service := Service{Store: store, Runtime: rt, Config: &Config{IdleTimeout: time.Minute}, Now: func() time.Time { return now }}
			ws := shared.Workspace{ID: "worker", ConnectionProfileID: "blocked", Ready: true}
			ready, err := service.StartForDispatch(t.Context(), &ws, tc.retry)
			if (err != nil) != tc.drift || ready != tc.ready || rt.inspections != 1 {
				t.Fatalf("ready=%v err=%v inspections=%d", ready, err, rt.inspections)
			}
			if !ready {
				if rt.reconciles != 0 || rt.configurations != 0 || store.saved.ID != "" {
					t.Fatal("prepared an unavailable worker")
				}
				return
			}
			if rt.reconciles != 1 || rt.configurations != 1 || store.saved.ID != ws.ID || store.saved.LastOpenedAt == nil || !store.saved.LastOpenedAt.Equal(now) {
				t.Fatal("missing ready-worker preparation")
			}
			if tc.active == 0 && (store.saved.IdleStopAt == nil || !store.saved.IdleStopAt.Equal(now.Add(time.Minute))) {
				t.Fatal("idle deadline did not reflect the dispatch")
			}
		})
	}
}

func TestReadyWorkerUsesOneInspectionBeforeSubmission(t *testing.T) {
	t.Parallel()
	rt := &dispatchRuntime{observation: shared.Observation{Running: true, Ready: true, Activity: shared.Activity{Known: true}}}
	service := Service{Store: &dispatchStore{}, Runtime: rt, Config: &Config{}, Now: time.Now}
	ws := shared.Workspace{ID: "worker", ConnectionProfileID: "blocked"}
	if err := service.Start(t.Context(), &ws); err != nil {
		t.Fatal(err)
	}
	if rt.inspections != 1 || rt.reconciles != 1 || rt.configurations != 1 {
		t.Fatalf("inspected %d, reconciled %d, applied policy %d", rt.inspections, rt.reconciles, rt.configurations)
	}
}
