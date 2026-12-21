package api

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"

	"agent-workbench/internal/projectfiles"
	"agent-workbench/internal/shared"
)

func inputKey(project, path string) string {
	return fmt.Sprintf("%s/work/inputs/%x", project, sha256.Sum256([]byte(path)))
}

func (s *Server) saveWorkInput(ctx context.Context, ws shared.Workspace, path string, data []byte) error {
	if !ws.PersonalAgent() {
		return nil
	}
	if !ws.ProjectWorktrees {
		return shared.CodedError{Status: 409, Code: "WORKTREE_UNAVAILABLE"}
	}
	return projectfiles.SaveArchive(ctx, s.cfg.ProjectFiles, inputKey(ws.ProjectID, path), data)
}

func attemptKey(project string, a shared.WorkAttempt) string {
	return project + "/work/" + a.WorkItemID + "/" + a.ID + "/"
}

// Complete storage before releasing the active attempt. The scheduler retries
// with the same worker receipt and immutable object keys on transient failures.
func (s *Server) archiveAttempt(ctx context.Context, project string, a shared.WorkAttempt) error {
	key := attemptKey(project, a)
	path := "/v1/tasks/" + a.TaskID
	var result []byte
	for {
		status, raw, err := s.Runtime.Agent(ctx, a.WorkspaceID, "GET", fmt.Sprintf("%s/result?offset=%d&limit=65536", path, len(result)), nil)
		var page struct {
			Task    string `json:"task_id"`
			Content string `json:"content"`
			Next    int    `json:"next_offset"`
		}
		if err != nil || status != 200 || json.Unmarshal(raw, &page) != nil || page.Task != a.TaskID || len(page.Content) > 65536 || len(result)+len(page.Content) > 32<<20 {
			return storageUnavailable
		}
		result = append(result, page.Content...)
		if page.Next == -1 {
			break
		}
		if page.Content == "" || page.Next != len(result) {
			return storageUnavailable
		}
	}
	if err := projectfiles.SaveArchive(ctx, s.cfg.ProjectFiles, key+"result", result); err != nil {
		return err
	}
	status, changes, err := s.Runtime.Agent(ctx, a.WorkspaceID, "GET", path+"/changes", nil)
	if err != nil || (status != 200 && status != 404) {
		return storageUnavailable
	}
	if status == 404 {
		changes = []byte("null")
	}
	if !json.Valid(changes) {
		return storageUnavailable
	}
	if err := projectfiles.SaveArchive(ctx, s.cfg.ProjectFiles, key+"changes", changes); err != nil {
		return err
	}
	for _, artifact := range a.Artifacts {
		status, data, err := s.Runtime.Agent(ctx, a.WorkspaceID, "GET", "/v1/artifacts/"+artifact.ID+"/content", nil)
		if err != nil || status != 200 || fmt.Sprintf("%x", sha256.Sum256(data)) != artifact.SHA256 {
			return storageUnavailable
		}
		if err = projectfiles.SaveArchive(ctx, s.cfg.ProjectFiles, key+artifact.ID, data); err != nil {
			return err
		}
	}
	return nil
}

func (s *Server) getWorkItemAttemptResult(w http.ResponseWriter, r *http.Request) error {
	project := r.URL.Query().Get("project_id")
	if !s.AuthorizeProject(w, r, project) {
		return nil
	}
	a, err := s.workRepository().Attempt(r.Context(), project, r.PathValue("id"), r.PathValue("attempt"))
	if err != nil {
		return workFailure.wrap(err)
	}
	if !a.ProjectSaved || !s.canReadWorkChat(r, project, a) {
		return notFound
	}
	data, err := projectfiles.ReadArchive(r.Context(), s.cfg.ProjectFiles, attemptKey(project, a)+"result")
	if err != nil {
		return storageUnavailable
	}
	w.Header().Set("Cache-Control", "private, no-store")
	shared.JSON(w, 200, map[string]any{"task_id": a.TaskID, "content": string(data), "next_offset": -1})
	return nil
}

// A caller may supply an existing file instead of inline instructions. Check
// its digest before archiving, or restore a prior immutable copy on retry.
func (s *Server) ensureWorkInput(ctx context.Context, ws *shared.Workspace, item shared.WorkItem) error {
	if err := s.Service.Start(ctx, ws); err != nil {
		return runtimeFailure.wrap(err)
	}
	if !ws.ProjectWorktrees {
		return shared.CodedError{Status: 409, Code: "WORKTREE_UNAVAILABLE"}
	}
	key := inputKey(item.ProjectID, item.SpecificationPath)
	data, archiveErr := projectfiles.ReadArchive(ctx, s.cfg.ProjectFiles, key)
	if archiveErr != nil {
		if item.LatestAttemptID != "" {
			a, err := s.workRepository().Attempt(ctx, item.ProjectID, item.ID, item.LatestAttemptID)
			if err != nil {
				return storageUnavailable
			}
			if a.WorkspaceID != ws.ID {
				return s.restoreWorkInput(ctx, *ws, item, a)
			}
		}
		body, _ := json.Marshal(shared.FileHandoff{Path: item.SpecificationPath})
		status, raw, e := s.Runtime.Agent(ctx, ws.ID, "POST", "/v1/files/read", body)
		var file shared.FileHandoff
		if e != nil || status != 200 || json.Unmarshal(raw, &file) != nil {
			return storageUnavailable
		}
		data = file.Content
	}
	if fmt.Sprintf("%x", sha256.Sum256(data)) != item.SpecificationDigest {
		return shared.CodedError{Status: 409, Code: "SPECIFICATION_DIGEST_MISMATCH"}
	}
	if archiveErr != nil {
		return s.saveWorkInput(ctx, *ws, item.SpecificationPath, data)
	}
	return s.stageWorkFile(ctx, ws.ID, item.SpecificationPath, data)
}

// Pre-archive threads can still have a complete, project-scoped copy
// in the history cache. Never execute redacted or partial text.
func (s *Server) restoreWorkInput(ctx context.Context, ws shared.Workspace, item shared.WorkItem, a shared.WorkAttempt) error {
	if a.TaskID == "" {
		return handoffHistoryUnavailable
	}
	records, err := s.Store.CachedMessages(ctx, a.WorkspaceID, a.TaskID, 16)
	if err != nil {
		return storageUnavailable
	}
	for _, v := range records {
		if v.Kind == "user.message" && !v.Truncated && fmt.Sprintf("%x", sha256.Sum256([]byte(v.Content))) == item.SpecificationDigest {
			return s.publishConversationFile(ctx, ws, item.SpecificationPath, []byte(v.Content))
		}
	}
	return handoffHistoryUnavailable
}
