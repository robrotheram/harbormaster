package api

import (
	"net/http"

	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
)

func (s *Server) registerConsoleUpgrade(mux *shared.ManagementMux) {
	shared.PostWorkspaceEnableT3.Register(mux, handleRequest(s.postWorkspaceEnableT3))
}

func (s *Server) postWorkspaceEnableT3(w http.ResponseWriter, r *http.Request) error {
	if !mutationKey(w, r) {
		return nil
	}
	unlock := s.operations.Lock(r.PathValue("id"))
	defer unlock()
	ws, ok := s.privateWorkspace(w, r)
	if !ok {
		return nil
	}
	if protocol.TaskProvider(ws.TemplateID) != "" || (ws.AgentKind != "codex" && ws.AgentKind != "t3") {
		shared.Error(w, 409, "AGENT_PROTOCOL_UNAVAILABLE")
		return nil
	}
	if err := s.Service.Start(r.Context(), &ws); err != nil {
		return runtimeFailure.wrap(err)
	}
	status, _, err := s.Runtime.Agent(r.Context(), ws.ID, "POST", "/v1/console/enable", nil)
	if err != nil || status != 200 {
		if status == 409 {
			shared.Error(w, 409, "WORKSPACE_BUSY")
		} else {
			shared.Error(w, 503, "CONSOLE_UPGRADE_REQUIRED")
		}
		return nil
	}
	ws.ConsoleEnabled = true
	if err := s.Store.Save(r.Context(), ws); err != nil {
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, ws)
	return nil
}
