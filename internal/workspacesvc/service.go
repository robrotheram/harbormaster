// Package workspacesvc coordinates workspace use cases. Callers serialize multi-step
// operations with Coordinator.Lock; quota reservations use a separate short lock.
package workspacesvc

import (
	"agent-workbench/internal/lifecycle"
	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
	"context"
	"errors"

	"log/slog"
	"time"
)

type Repository interface {
	Project(context.Context, string) (shared.Project, error)
	Workspaces(context.Context) ([]shared.Workspace, error)
	Save(context.Context, shared.Workspace) error
	WorkerLimits(context.Context, string, shared.WorkerLimitDefaults) (shared.WorkerLimits, error)
	CheckWorkspaceCapacity(context.Context, shared.Workspace, shared.WorkspaceLimits) error
	ReserveWorkspace(context.Context, *shared.Workspace, shared.WorkspaceLimits) error
	ConnectionProfilesByID(context.Context, []string) ([]shared.ConnectionProfile, error)
}
type Config struct {
	SharedWorkspaceID string
	IdleTimeout       time.Duration
	Limits            shared.WorkspaceLimits
	WorkerDefaults    shared.WorkerLimitDefaults
}

type Service struct {
	Store       Repository
	Runtime     protocol.Runtime
	Config      *Config
	Now         func() time.Time
	Coordinator *Coordinator
	BeforeStop  func(context.Context, shared.Workspace)
	// ReviewCapacity may yield at most one idle worker in this project. A
	// readiness probe passes release=false and must remain read-only.
	ReviewCapacity func(ctx context.Context, requested shared.Workspace, release bool) bool
}

type Coordinator = shared.WorkspaceLocks

func Reserved(w shared.Workspace) bool { return w.State != "STOPPED" }
func (s *Service) Refresh(ctx context.Context, w *shared.Workspace) error {
	o, err := s.Runtime.Inspect(ctx, w.ID)
	if err != nil {
		w.WorkerImage = nil
		w.State = "UNKNOWN"
		w.StartupReason = ""
		w.Ready = false
		w.IdleStopAt = nil
		return err
	}
	lifecycle.ApplyObservation(w, o, s.Now(), s.Config.IdleTimeout)
	return nil
}

// ObserveTask preserves the existing cold-read wake behavior, but polling an
// available task never renews the explicit user-open timestamp.
func (s *Service) ObserveTask(ctx context.Context, w *shared.Workspace) error {
	if err := s.Refresh(ctx, w); err != nil {
		return err
	}
	if !w.Ready {
		return s.start(ctx, w, false, false)
	}
	return nil
}
func (s *Service) report(stage string, w shared.Workspace, err error) {
	if err != nil {
		slog.Error("workspace persistence failed", "stage", stage, "workspace_id", w.ID, "code", "STORAGE_UNAVAILABLE")
	}
}
func (s *Service) Start(ctx context.Context, w *shared.Workspace) error {
	return s.start(ctx, w, true, false)
}

// StartForDispatch checks availability and prepares the worker under the
// caller's workspace lock. A lost receipt can be retried on a busy worker
// because dispatch reuses its acceptance key. Unknown activity must wait.
func (s *Service) StartForDispatch(ctx context.Context, w *shared.Workspace, retry bool) (bool, error) {
	observation, err := s.Runtime.Inspect(ctx, w.ID)
	if err != nil {
		// The scheduler will inspect again on its next pass.
		return false, nil
	}
	now := s.Now()
	lifecycle.ApplyObservation(w, observation, now, s.Config.IdleTimeout)
	if w.State == "UNKNOWN" || w.ActiveRuns > 0 && !retry {
		return false, nil
	}
	if !w.Ready {
		// A cold start still resolves profiles and verifies quota and capabilities.
		err = s.Start(ctx, w)
		return err == nil, err
	}
	if err := s.validateStart(w); err != nil {
		return false, err
	}
	// Recompute the idle deadline using this opening time and the same live
	// observation. No cached readiness or network policy is trusted here.
	w.LastOpenedAt = &now
	lifecycle.ApplyObservation(w, observation, now, s.Config.IdleTimeout)
	err = s.prepareReady(ctx, w)
	return err == nil, err
}

func (s *Service) validateStart(w *shared.Workspace) error {
	if s.Config.SharedWorkspaceID != "" && w.ID != s.Config.SharedWorkspaceID {
		return shared.CodedError{Status: shared.StatusConflict, Code: "SHARED_WORKSPACE_ONLY"}
	}
	if w.AgentKind != "" && !shared.ValidAgentKind(w.AgentKind) {
		return shared.CodedError{Status: shared.StatusConflict, Code: "UNSUPPORTED_AGENT_KIND"}
	}
	return nil
}

func (s *Service) prepareReady(ctx context.Context, w *shared.Workspace) error {
	if err := lifecycle.CheckConnections(*w); err != nil {
		return err
	}
	if err := s.Runtime.Reconcile(ctx, w.ID); err != nil {
		return err
	}
	if err := s.ConfigureConnections(ctx, *w); err != nil {
		return err
	}
	if err := s.RestoreConsole(ctx, *w); err != nil {
		return err
	}
	return s.Store.Save(ctx, *w)
}

func (s *Service) start(ctx context.Context, w *shared.Workspace, opened, updateImage bool) error {
	if err := s.validateStart(w); err != nil {
		return err
	}
	if opened {
		now := s.Now()
		w.LastOpenedAt = &now
	}
	if err := s.Refresh(ctx, w); err != nil {
		return err
	}
	// Only a stopped worker can adopt a changed profile. Recheck state
	// after that lookup, but avoid a second inspect for a running worker.
	if w.State == "STOPPED" && len(w.SelectedConnectionProfileIDs()) != 0 {
		if err := s.ResolveConnectionProfiles(ctx, w); err != nil {
			return err
		}
		if err := s.Refresh(ctx, w); err != nil {
			return err
		}
	}
	if w.Ready {
		return s.prepareReady(ctx, w)
	}
	if err := lifecycle.CheckConnections(*w); err != nil {
		return err
	}
	c, err := s.Runtime.Capabilities(ctx)
	if err != nil {
		return err
	}
	if c.SchemaVersion != 1 {
		return protocol.ErrCapabilitiesIncompatible
	}
	if !c.SupportsTemplate(w.TemplateID) {
		return shared.CodedError{Status: shared.StatusConflict, Code: "AGENT_PROTOCOL_UNAVAILABLE"}
	}
	requested := protocol.ResourceLimits{CPUCores: w.CPULimit, MemoryBytes: w.MemoryLimitBytes}
	if err := protocol.CheckResources(&requested, c.Resources); err != nil {
		return err
	}
	if err := checkNetwork(*w, c); err != nil {
		return err
	}
	w.State = "STARTING"
	w.StartupReason = ""
	w.UpdatedAt = s.Now()
	e := s.Store.ReserveWorkspace(ctx, w, s.Config.Limits)
	if opened && s.canUseReviewCapacity(*w, e) && s.ReviewCapacity(ctx, *w, true) {
		// Another start can win this slot. The store always arbitrates admission.
		e = s.Store.ReserveWorkspace(ctx, w, s.Config.Limits)
	}
	if e != nil {
		return e
	}
	return s.startReserved(ctx, w, updateImage || (w.AutoUpdateImage && w.WorkerImage != nil))
}

func (s *Service) canUseReviewCapacity(w shared.Workspace, err error) bool {
	var limit shared.WorkspaceLimitError
	return s.ReviewCapacity != nil && s.Config.SharedWorkspaceID == "" &&
		w.PersonalAgent() && !w.Shared && errors.As(err, &limit) &&
		(limit.Scope == "global_cpu" || limit.Scope == "global_memory")
}

// Update starts a retained worker on the controller-approved image. The caller
// holds the worker operation lock across the idle check, stop and restart.
func (s *Service) Update(ctx context.Context, w *shared.Workspace) error {
	if err := s.Refresh(ctx, w); err != nil {
		return err
	}
	if w.WorkerImage == nil || w.Shared {
		return shared.CodedError{Status: 409, Code: "WORKER_UPDATE_UNAVAILABLE"}
	}
	if w.WorkerImage.Current == w.WorkerImage.Target {
		return nil
	}
	if w.State != "STOPPED" {
		if err := s.Stop(ctx, w); err != nil {
			return err
		}
	}
	return s.start(ctx, w, true, true)
}

func (s *Service) startReserved(ctx context.Context, w *shared.Workspace, updateImage bool) error {
	project, err := s.Store.Project(ctx, w.ProjectID)
	if err != nil {
		w.State = "ERROR"
		w.Ready = false
		s.report("lifecycle", *w, s.Store.Save(ctx, *w))
		return err
	}
	_, e := s.Runtime.StartConfigured(ctx, w.ID, protocol.WorkspaceSpec{
		Repositories:   project.Repositories,
		UpdateImage:    updateImage,
		Resources:      &protocol.ResourceLimits{CPUCores: w.CPULimit, MemoryBytes: w.MemoryLimitBytes},
		ConnectionMode: w.EffectiveConnections().Mode,
		ProjectID:      w.ProjectID,
		HomeID:         w.HomeID,
		AgentKind:      w.AgentKind,
		TemplateID:     w.TemplateID,
		ConsoleEnabled: w.ConsoleEnabled,
		Name:           w.Name,
		ParentID:       w.ParentID,
		Branch:         w.Branch,
	})
	if e != nil {
		w.State = "ERROR"
		w.Ready = false
		s.report("lifecycle", *w, s.Store.Save(ctx, *w))
		return e
	}
	if e = s.ConfigureConnections(ctx, *w); e != nil {
		return e
	}
	if e = s.Refresh(ctx, w); e != nil {
		return e
	}
	if e = s.RestoreConsole(ctx, *w); e != nil {
		return e
	}
	return s.Store.Save(ctx, *w)
}
func (s *Service) Stop(ctx context.Context, w *shared.Workspace) error {
	if e := s.Refresh(ctx, w); e != nil {
		return e
	}
	if w.State == "STOPPED" {
		return s.Store.Save(ctx, *w)
	}
	if w.State != "READY" || w.ActiveRuns > 0 || w.BackgroundJobs > 0 {
		return shared.CodedError{Status: shared.StatusConflict, Code: "WORKSPACE_BUSY"}
	}
	if s.BeforeStop != nil {
		s.BeforeStop(ctx, *w)
	}
	return s.stop(ctx, w, s.Runtime.Stop)
}

func (s *Service) ForceStop(ctx context.Context, w *shared.Workspace) error {
	runtime, ok := s.Runtime.(interface {
		ForceStop(context.Context, string) error
	})
	if !ok {
		return shared.CodedError{Status: shared.StatusServiceUnavailable, Code: "FORCE_STOP_UNAVAILABLE"}
	}
	return s.stop(ctx, w, runtime.ForceStop)
}

func (s *Service) stop(ctx context.Context, w *shared.Workspace, stop func(context.Context, string) error) error {
	w.State = "STOPPING"
	w.Ready = false
	if e := s.Store.Save(ctx, *w); e != nil {
		return e
	}
	if e := stop(ctx, w.ID); e != nil {
		w.State = "UNKNOWN"
		s.report("lifecycle", *w, s.Store.Save(ctx, *w))
		return e
	}
	w.State = "STOPPED"
	w.StartupReason = ""
	w.ActiveRuns, w.BackgroundJobs = 0, 0
	w.IdleStopAt = nil
	w.UpdatedAt = s.Now()
	return s.Store.Save(ctx, *w)
}

// Only publish a new snapshot once every linked profile resolves. A change
// to open or blocked must never silently override another profile.
func (s *Service) ResolveConnectionProfiles(ctx context.Context, w *shared.Workspace) error {
	ids := w.SelectedConnectionProfileIDs()
	if len(ids) == 0 {
		return nil
	}
	invalid := shared.CodedError{Status: shared.StatusBadRequest, Code: "INVALID_CONNECTION_PROFILE"}
	profiles, err := s.Store.ConnectionProfilesByID(ctx, ids)
	if err != nil || len(profiles) != len(ids) {
		return invalid
	}
	if len(profiles) == 1 {
		p := profiles[0]
		if !p.Policy.ValidProfile() {
			return invalid
		}
		w.ConnectionProfileID, w.ConnectionProfileRevision = p.ID, p.Revision
		w.ConnectionProfileIDs, w.ConnectionProfileRevisions = nil, nil
		w.Connections = &p.Policy
		return nil
	}
	policy := shared.ConnectionPolicy{Mode: "allowlist", Destinations: []string{}}
	revisions := make(map[string]int, len(ids))
	seen := make(map[string]bool)
	for _, p := range profiles {
		if p.Policy.Mode != "allowlist" || !p.Policy.ValidProfile() {
			return invalid
		}
		revisions[p.ID] = p.Revision
		for _, dest := range p.Policy.Destinations {
			if !seen[dest] {
				seen[dest] = true
				policy.Destinations = append(policy.Destinations, dest)
			}
		}
	}
	if !policy.Valid() {
		return invalid
	}
	w.ConnectionProfileRevisions = revisions
	w.Connections = &policy
	return nil
}

func (s *Service) ConfigureConnections(ctx context.Context, w shared.Workspace) error {
	return s.Runtime.ConfigureConnections(ctx, w.ID, w.EffectiveConnections())
}
