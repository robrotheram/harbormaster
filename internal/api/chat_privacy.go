package api

import (
	"net/http"

	"agent-workbench/internal/shared"
)

// Automation can own a worker without owning an agent subscription. This
// value cannot collide with a human ID. Project authorization is required
// separately, even when two projects have the same credential scope.
func (p principal) workspaceOwner() string {
	if p.projectID != "" {
		return shared.ProjectCredentialOwner
	}
	return p.subscriptionOwner()
}

// A worker can retain prompts, transcripts and staged inputs even when an
// attempt was never dispatched. Project membership alone cannot authorize
// worker-private data. The operator keeps access to legacy unowned workers.
func privateChatTarget(p principal, ws shared.Workspace) bool {
	if p.human.ID != "" {
		return !ws.Shared && ws.AgentOwner == p.human.ID
	}
	if p.projectID != "" {
		return !ws.Shared && ws.ProjectID == p.projectID && ws.AgentOwner == p.workspaceOwner()
	}
	return p.admin && (ws.AgentOwner == "" || ws.AgentOwner == shared.SubscriptionIdentity("local", "operator"))
}

func (s *Server) privateWorkspace(w http.ResponseWriter, r *http.Request) (shared.Workspace, bool) {
	ws, ok := s.workspace(w, r)
	if ok && !privateChatTarget(principalFrom(r), ws) {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return shared.Workspace{}, false
	}
	return ws, ok
}
