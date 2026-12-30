package workspacesvc

import (
	"context"
	"errors"
	"fmt"
	"time"

	"agent-workbench/internal/lifecycle"
	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
)

type StartCheck struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	Status  string `json:"status"`
	Code    string `json:"code,omitempty"`
	Message string `json:"message"`
}
type StartReadiness struct {
	WorkspaceID string       `json:"workspace_id"`
	ProjectID   string       `json:"project_id"`
	CheckedAt   time.Time    `json:"checked_at"`
	CanStart    bool         `json:"can_start"`
	Checks      []StartCheck `json:"checks"`
}

func checkNetwork(w shared.Workspace, c protocol.RuntimeCapability) error {
	for _, mode := range c.NetworkModes {
		if mode == w.EffectiveConnections().Mode {
			return nil
		}
	}
	return shared.CodedError{Status: shared.StatusServiceUnavailable, Code: "NETWORK_POLICY_UNAVAILABLE"}
}

// StartReadiness observes a copy. It never reserves capacity, writes metadata,
// reconciles connections, starts compute or contacts a model provider. Start
// still rechecks admission under the quota lock; this result is not a lease.
func (s *Service) StartReadiness(ctx context.Context, w shared.Workspace) StartReadiness {
	out := StartReadiness{WorkspaceID: w.ID, ProjectID: w.ProjectID, CheckedAt: s.Now(), CanStart: true, Checks: []StartCheck{}}
	add := func(id, label, status, code, message string) {
		out.Checks = append(out.Checks, StartCheck{id, label, status, code, message})
		if status != "passed" && status != "warning" {
			out.CanStart = false
		}
	}
	if err := s.Refresh(ctx, &w); err != nil {
		add("state", "Worker state", "unknown", "RUNTIME_UNAVAILABLE", "Could not reach the runtime. Check Platform services, then check again.")
	} else if w.State != "STOPPED" {
		if w.Ready {
			add("state", "Worker state", "blocked", "ALREADY_RUNNING", "This worker is already running. Close this check and open the worker.")
		} else {
			add("state", "Worker state", "blocked", "NOT_READY", "The worker is transitioning or its state is unknown. Wait for it to settle, then check again.")
		}
	} else {
		add("state", "Worker state", "passed", "", "Stopped and available to start.")
	}
	if w.State == "STOPPED" && w.WorkerImage != nil && w.WorkerImage.Current != w.WorkerImage.Target && !w.AutoUpdateImage {
		add("image", "Worker image", "blocked", "WORKER_UPDATE_REQUIRED", "Open this worker and select Update worker to start it on the available image.")
	}
	if w.AgentKind != "" && !shared.ValidAgentKind(w.AgentKind) {
		add("agent", "Agent type", "blocked", "UNSUPPORTED_AGENT_KIND", "This agent type is unavailable. Choose a supported worker.")
	}
	profileOK := true
	if err := s.ResolveConnectionProfiles(ctx, &w); err != nil {
		profileOK = false
		add("profile", "Connection profiles", "blocked", "INVALID_CONNECTION_PROFILE", "The selected profiles are unavailable or cannot be combined. Review network access in worker settings.")
	}
	c, err := s.Runtime.Capabilities(ctx)
	if errors.Is(err, protocol.ErrCapabilitiesIncompatible) || (err == nil && c.SchemaVersion != 1) {
		add("runtime", "Runtime compatibility", "blocked", "RUNTIME_CAPABILITIES_INCOMPATIBLE", "The runtime controller uses an incompatible capability format. Update the host controller to match the control plane, then check again.")
	} else if err != nil {
		add("runtime", "Runtime compatibility", "unknown", "RUNTIME_UNAVAILABLE", "Could not verify runtime capabilities. Check Platform services, then check again.")
	} else {
		add("runtime", "Runtime compatibility", "passed", "", "The controller reports a supported capability format.")
		if !c.SupportsTemplate(w.TemplateID) {
			add("template", "Worker image", "blocked", "AGENT_PROTOCOL_UNAVAILABLE", "The runtime does not have this task template configured.")
		}
		requested := protocol.ResourceLimits{CPUCores: w.CPULimit, MemoryBytes: w.MemoryLimitBytes}
		if err := protocol.CheckResources(&requested, c.Resources); err != nil {
			add("resources", "Worker allocation", "blocked", "RESOURCE_LIMIT_UNAVAILABLE", fmt.Sprintf("This worker requests %g CPU and %d MiB. The installed template supports %g CPU and %d MiB. Use a matching worker template or update the runtime configuration.", w.CPULimit, w.MemoryLimitBytes/(1<<20), c.Resources.CPUCores, c.Resources.MemoryBytes/(1<<20)))
		} else {
			add("resources", "Worker allocation", "passed", "", "The runtime supports this worker's CPU and memory allocation.")
		}
		if profileOK {
			if lifecycle.CheckConnections(w) != nil || checkNetwork(w, c) != nil {
				add("network", "Connections", "blocked", "NETWORK_POLICY_UNAVAILABLE", "The runtime cannot apply these connections. Choose a supported profile in worker settings.")
			} else {
				add("network", "Connections", "passed", "", "The runtime supports the selected connection policy.")
			}
		}
		if w.ParentID != "" && !c.BranchSeed {
			add("branch", "Branch workspace", "blocked", "BRANCH_SEED_UNAVAILABLE", "This runtime cannot create a worker from another workspace. Create an independent worker instead.")
		}
	}
	if err := s.Store.CheckWorkspaceCapacity(ctx, w, s.Config.Limits); err != nil {
		if errors.Is(err, shared.ErrQuotaExceeded) {
			message := "The platform has insufficient resources for this worker."
			var exceeded shared.WorkspaceLimitError
			if errors.As(err, &exceeded) {
				switch exceeded.Scope {
				case "global_running":
					message = "Shared mode supports one running worker."
				case "global_cpu":
					message = fmt.Sprintf("Starting this worker would exceed the platform CPU budget of %g cores.", exceeded.Limit)
				case "global_memory":
					message = fmt.Sprintf("Starting this worker would exceed the platform memory budget of %g MiB.", exceeded.Limit/(1<<20))
				}
			}
			if s.canUseReviewCapacity(w, err) && s.ReviewCapacity(ctx, w, false) {
				add("capacity", "Platform capacity", "warning", "REVIEW_CAPACITY_AVAILABLE",
					"Starting will try to release an idle project agent after checking that its work can still be reviewed.")
			} else {
				add("capacity", "Platform capacity", "blocked", "QUOTA_EXCEEDED", message+" Stop an idle worker and check again.")
			}
		} else {
			add("capacity", "Platform capacity", "unknown", "STORAGE_UNAVAILABLE", "Could not read current allocations. Check Platform services, then check again.")
		}
	} else {
		add("capacity", "Platform capacity", "passed", "", "Current allocations leave enough capacity for this worker.")
	}
	if w.State == "STOPPED" {
		limits, err := s.Store.WorkerLimits(ctx, w.ProjectID, s.Config.WorkerDefaults)
		if err != nil {
			add("worker-limits", "Worker limits", "warning", "STORAGE_UNAVAILABLE", "Could not check worker limits.")
		} else {
			if p := limits.Project; p.ExceededBy(1) {
				add("project-limit", "Project worker limit", "warning", "PROJECT_WORKER_SOFT_LIMIT", fmt.Sprintf("Starting this worker would bring this project to %d workers, above its worker limit of %d.", p.Running+1, p.SoftLimit))
			}
			if g := limits.Global; g.ExceededBy(1) {
				add("global-limit", "Global worker limit", "warning", "GLOBAL_WORKER_SOFT_LIMIT", fmt.Sprintf("Starting this worker would exceed the global worker limit of %d.", g.SoftLimit))
			}
		}
	}
	return out
}
