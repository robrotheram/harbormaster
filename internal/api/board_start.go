package api

import (
	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
)

// Start a planned outcome in place: retain its task ID, ownership and dependencies.
// The first run has a stable receipt key so reconnects cannot create extra jobs.
func (s *Server) registerBoardStart(mux *shared.ManagementMux) {
	shared.PostBoardByIDStart.Register(mux, handleRequest(s.postBoardByIDStart))
}

func (s *Server) checkWorkDependencies(w http.ResponseWriter, r *http.Request, repo orchestration.Repository, card store.BoardItem) bool {
	return checkDependencies(w, r, repo, card, false)
}

func (s *Server) checkIntegrationDependencies(w http.ResponseWriter, r *http.Request, repo orchestration.Repository, project, id string) bool {
	card, err := s.Store.BoardItem(r.Context(), project, id)
	if err != nil {
		workFailure.write(w, err)
		return false
	}
	return checkDependencies(w, r, repo, card, true)
}

func checkDependencies(w http.ResponseWriter, r *http.Request, repo orchestration.Repository, card store.BoardItem, integrating bool) bool {
	for _, id := range card.Dependencies {
		mode := card.DependencyMode(id)
		if mode == "related" || mode == "integrated" && !integrating {
			continue
		}
		item, err := repo.Work(r.Context(), card.ProjectID, id)
		if err != nil {
			workFailure.write(w, err)
			return false
		}
		// An abandoned task, a planned Done or a closed upstream issue is
		// never evidence of an acceptance or integration.
		accepted := item.State == "completed" || item.State == "accepted"
		current := item.Approval != nil && item.Approval.Attempt == item.LatestAttemptID
		satisfied := accepted || (current && item.State == "awaiting_review" && item.Approval.IntegratedAt == nil)
		if mode == "integrated" {
			external := item.ProviderIntegration != nil && item.ProviderIntegration.Attempt == item.LatestAttemptID
			satisfied = accepted && item.FileSpace == "worktree" && (external || current && item.Approval.IntegratedAt != nil)
		}
		if !satisfied {
			shared.Error(w, http.StatusConflict, "WORK_DEPENDENCIES_PENDING")
			return false
		}
	}
	return true
}

func (s *Server) postBoardByIDStart(w http.ResponseWriter, r *http.Request) error {
	var in boardStartInput
	if !decodeRouteBody(w, r, &in) || !s.AuthorizeProject(w, r, in.ProjectID) {
		return nil
	}
	id := r.PathValue("id")
	unlock := s.operations.Lock("board:"+id, "work:"+id)
	defer unlock()
	repo := s.workRepository()
	item, err := repo.Work(r.Context(), in.ProjectID, id)
	if err != nil {
		return workFailure.wrap(err)
	}
	b, err := s.Store.BoardItem(r.Context(), in.ProjectID, id)
	if err != nil {
		return workFailure.wrap(err)
	}
	if b.Revision != in.Revision || b.Stage == "archived" {
		shared.Error(w, 409, "BOARD_REVISION_CONFLICT")
		return nil
	}
	p := principalFrom(r)
	if !p.admin && ((p.human.ID != "" && item.ControllerID != "" && item.ControllerID != p.human.ID) || (p.human.ID == "" && item.ControllerID != "")) {
		shared.Error(w, 403, "AGENT_CONTROLLER_REQUIRED")
		return nil
	}
	key := "board-start-" + id
	if item.LatestAttemptID != "" {
		// Only replay this action's receipt, never trigger another run.
		receipt, err := repo.AttemptByDeliveryKey(r.Context(), in.ProjectID, id, key)
		if err != nil {
			shared.Error(w, 409, "WORK_STATE_CONFLICT")
			return nil
		}
		shared.JSON(w, 200, attemptForReader(p, item, receipt))
		return nil
	}
	if item.State != "planned" && item.State != "draft" && item.State != "in_progress" {
		shared.Error(w, 409, "WORK_STATE_CONFLICT")
		return nil
	}
	if !validExplicitSelection(in.Selection) || (in.WorkspaceID != "" && (!shared.ValidID(in.WorkspaceID) || (item.WorkspaceID != "" && item.WorkspaceID != in.WorkspaceID))) {
		return invalidRequest
	}
	if !s.checkWorkDependencies(w, r, repo, b) {
		return nil
	}
	previous := item
	if in.Selection != nil {
		item.Provider, item.Model, item.ReasoningEffort = in.Selection.Provider, in.Selection.Model, in.Selection.ReasoningEffort
	}
	if s.cfg.RequireAgentSelection && item.Provider == "" {
		return workFailure.wrap(agentSelectionRequired)
	}
	if in.WorkspaceID != "" {
		item.WorkspaceID = in.WorkspaceID
	}
	if in.WorkspaceID == "" && item.WorkspaceID != "" {
		automatic, err := s.usesProjectAgent(r, item)
		if err != nil {
			return storageFailure.wrap(err)
		}
		if automatic {
			item.WorkspaceID, err = s.personalWorkTarget(r, item)
			if err != nil {
				return requestFailure.wrap(err)
			}
		}
	}
	if item.WorkspaceID == "" {
		if s.cfg.SharedWorkspaceID != "" && !p.admin {
			shared.Error(w, http.StatusConflict, "WORKER_SELECTION_REQUIRED")
			return nil
		}
		agent, _, err := s.createWorkspace(r.Context(), p, workspaceCreate{Project: in.ProjectID, ProjectAgent: true})
		if err != nil {
			return requestFailure.wrap(err)
		}
		item.WorkspaceID = agent.ID
	}
	ws, err := s.Store.Workspace(r.Context(), item.WorkspaceID)
	if err != nil || !s.workspaceInProject(ws, in.ProjectID) || !privateChatTarget(p, ws) || (ws.AgentKind != "" && !shared.ValidAgentKind(ws.AgentKind)) {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil
	}
	return s.startBoardWorkspace(w, r, in, b, previous, item, key)
}

type boardStartInput struct {
	ProjectID   string             `json:"project_id"`
	Revision    int                `json:"revision"`
	WorkspaceID string             `json:"workspace_id,omitempty"`
	Selection   *shared.AgentModel `json:"selection,omitempty"`
}

func (s *Server) startBoardWorkspace(w http.ResponseWriter, r *http.Request, in boardStartInput, b store.BoardItem, previous, item shared.WorkItem, key string) error {
	release := s.operations.Lock(item.WorkspaceID)
	defer release()
	ws, err := s.Store.Workspace(r.Context(), item.WorkspaceID)
	if err != nil || !s.workspaceInProject(ws, in.ProjectID) || !privateChatTarget(principalFrom(r), ws) {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil
	}
	if err = s.checkProjectAgentAvailable(r.Context(), ws); err != nil {
		return err
	}
	if err = s.prepareTaskSubscription(r, ws, item.Provider); err != nil {
		return workFailure.wrap(err)
	}
	publish := b.Description != nil || item.SpecificationPath == "" || !ownsSpecification(principalFrom(r), item)
	if !publish && ws.PersonalAgent() {
		if err := s.ensureWorkInput(r.Context(), &ws, item); err != nil {
			return requestFailure.wrap(err)
		}
	} else if publish || in.Selection != nil {
		if err = s.Service.Start(r.Context(), &ws); err != nil {
			return runtimeFailure.wrap(err)
		}
	}
	if in.Selection != nil {
		if err = s.checkAgentSelection(r.Context(), ws.ID, in.Selection); err != nil {
			return runtimeFailure.wrap(err)
		}
	}
	if publish {
		item.ChatOwnerID = chatActor(principalFrom(r))
		content := "# " + b.Title + "\n\n"
		if b.Source != nil {
			content += fmt.Sprintf("Source: %s\nRepository: %s\n\n", b.Source.URL, b.Source.Repository)
		}
		if b.Description != nil {
			content += *b.Description
		}
		content, err = s.featureInstructions(r.Context(), item, content)
		if err != nil {
			return err
		}
		if len(content) > 65536 {
			return invalidRequest
		}
		digest := sha256.Sum256([]byte(content))
		item.SpecificationDigest = hex.EncodeToString(digest[:])
		item.SpecificationPath = fmt.Sprintf("work-requests/%s-%d-%s.md", item.ID, b.Revision, item.SpecificationDigest[:16])
		if err := s.saveWorkInput(r.Context(), ws, item.SpecificationPath, []byte(content)); err != nil {
			return requestFailure.wrap(err)
		}
		body, _ := json.Marshal(shared.FileHandoff{Path: item.SpecificationPath, Content: []byte(content)})
		status, _, err := s.Runtime.Agent(r.Context(), ws.ID, "POST", "/v1/files/write-new", body)
		if err != nil {
			shared.Error(w, 503, "PRIVATE_PUBLICATION_FAILED")
			return nil
		}
		if status == 409 {
			body, _ = json.Marshal(shared.FileHandoff{Path: item.SpecificationPath})
			status, data, err := s.Runtime.Agent(r.Context(), ws.ID, "POST", "/v1/files/read", body)
			var prior shared.FileHandoff
			if err != nil || status != 200 || json.Unmarshal(data, &prior) != nil || string(prior.Content) != content {
				shared.Error(w, 409, "PRIVATE_PUBLICATION_UNCONFIRMED")
				return nil
			}
		} else if status != 201 {
			shared.Error(w, 503, "PRIVATE_PUBLICATION_FAILED")
			return nil
		}
	}
	if item.ControllerID == "" {
		item.ControllerID = principalFrom(r).human.ID
	}
	item.AutomaticWorker = ws.PersonalAgent()
	item.UpdatedAt = s.now()
	repo := s.workRepository()
	if err = repo.ReplaceWork(r.Context(), previous, item); err != nil {
		return workFailure.wrap(err)
	}
	attempt, err := repo.RunWork(r.Context(), in.ProjectID, item.ID, key, s.now())
	if err != nil {
		return workFailure.wrap(err)
	}
	s.notifyWorkReady()
	shared.JSON(w, 202, attemptForReader(principalFrom(r), item, attempt))
	return nil
}
