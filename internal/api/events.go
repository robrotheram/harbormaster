package api

import (
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
)

type workspaceEventCache struct {
	seen  map[string]bool
	state string
}

// Mirror safe metadata into platform storage so logs remain readable after a VM stops.
func (s *Server) captureEvents(ctx context.Context, ws shared.Workspace, body []byte) {
	s.eventsMu.Lock()
	defer s.eventsMu.Unlock()
	if s.eventCache == nil {
		s.eventCache = make(map[string]*workspaceEventCache)
	}
	cache := s.eventCache[ws.ID]
	if cache == nil {
		cache = &workspaceEventCache{}
		s.eventCache[ws.ID] = cache
	}
	if cache.seen == nil || len(cache.seen) > 2400 {
		cache.seen = make(map[string]bool)
	}
	var list struct {
		Events    []shared.ActivityEvent `json:"events"`
		Supported bool                   `json:"events_supported"`
	}
	batch := []shared.ActivityEvent{}
	if json.Unmarshal(body, &list) == nil {
		for i, v := range list.Events {
			if i >= 200 {
				break
			}
			if shared.SafeActivityEvent(v) && !cache.seen[v.ID] {
				batch = append(batch, v)
			}
		}
	}
	state := fmt.Sprintf("%s/%d/%d", ws.State, ws.ActiveRuns, ws.BackgroundJobs)
	if cache.state != state {
		batch = append(batch, shared.ActivityEvent{ID: shared.NewID("evt_"), At: s.now(), Source: "workspace", Kind: "workspace.state", Status: ws.State})
	}
	// Native task metadata provides baseline history for older guest images.
	if !list.Supported {
		for i, t := range decodeObservedTasks(body, ws.ID) {
			if i >= 1000 {
				break
			}
			if !shared.ValidTask(t, ws.ID) {
				continue
			}
			hash := sha256.Sum256([]byte(ws.ID + "/" + t.ID + "/" + t.State + "/" + t.UpdatedAt.String()))
			eventID := "evt_" + hex.EncodeToString(hash[:16])
			if cache.seen[eventID] {
				continue
			}
			kind := "task." + t.State
			switch t.State {
			case "running":
				kind = "task.started"
			case "queued", "succeeded", "failed", "cancelled":
			default:
				continue
			}
			batch = append(batch, shared.ActivityEvent{ID: eventID, At: t.UpdatedAt, Source: "workspace", Kind: kind, TaskID: t.ID})
		}
	}
	if len(batch) == 0 {
		return
	}
	if s.Store.SaveEvents(ctx, ws, batch) == nil {
		for _, v := range batch {
			cache.seen[v.ID] = true
		}
		cache.state = state
	}
}
func (s *Server) registerEvents(mux *shared.ManagementMux) {
	shared.GetWorkspaceLogs.Register(mux, handleRequest(s.getWorkspaceLogs))
	shared.GetAllWorkspaceLogs.Register(mux, handleRequest(s.getAllWorkspaceLogs))
}

func (s *Server) getWorkspaceLogs(w http.ResponseWriter, r *http.Request) error {
	ws, ok := s.workspace(w, r)
	if !ok {
		return nil
	}
	events, e := s.Store.Events(r.Context(), ws.ProjectID, ws.ID)
	if e != nil {
		return storageFailure.wrap(e)
	}
	services := []map[string]string{}
	if ws.Ready && ws.AgentKind == "hermes" {
		status, b, e := s.Runtime.Agent(r.Context(), ws.ID, "GET", "/v1/matrix/status", nil)
		var state struct {
			State string `json:"state"`
		}
		if e == nil && status == 200 && json.Unmarshal(b, &state) == nil {
			switch state.State {
			case "connected", "starting", "failed", "disconnected":
				services = append(services, map[string]string{"name": "Matrix listener", "state": state.State})
			}
		}
	}
	shared.JSON(w, 200, map[string]any{"items": events, "services": services, "workspace_id": ws.ID, "project_id": ws.ProjectID, "state": ws.State, "active_runs": ws.ActiveRuns, "background_jobs": ws.BackgroundJobs})
	return nil
}

func (s *Server) getAllWorkspaceLogs(w http.ResponseWriter, r *http.Request) error {
	project, ok := s.ProjectForRequest(w, r, r.URL.Query().Get("project_id"))
	if !ok {
		return nil
	}
	events, e := s.Store.Events(r.Context(), project, "")
	if e != nil {
		return storageFailure.wrap(e)
	}
	shared.JSON(w, 200, map[string]any{"items": events})
	return nil
}

func decodeObservedTasks(body []byte, workspace string) []shared.Task {
	var list struct {
		Items []json.RawMessage `json:"items"`
	}
	if len(body) > store.WorkerMetadataResponseLimit || json.Unmarshal(body, &list) != nil {
		return nil
	}
	tasks := make([]shared.Task, 0)
	for _, raw := range list.Items {
		var task shared.Task
		if len(raw) <= store.WorkerMetadataRecordLimit && json.Unmarshal(raw, &task) == nil && shared.ValidTask(task, workspace) {
			task.ErrorCode = shared.SanitizedTaskError(task.ErrorCode)
			tasks = append(tasks, task)
		}
	}
	return tasks
}
