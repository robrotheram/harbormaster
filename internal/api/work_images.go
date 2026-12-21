package api

import (
	"bytes"
	"encoding/json"
	"image"
	"net/http"
	"path"
	"regexp"
	"strings"

	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/projectfiles"
	"agent-workbench/internal/shared"
)

var reviewImagePath = regexp.MustCompile(`^work-requests/followup-[a-f0-9]{64}-screenshot-[1-4]\.(png|jpeg)$`)

// Images and chart data referenced by the latest reply may not be retained
// artifacts. Read them from that work's private workspace, never a host path.
func (s *Server) registerWorkImages(mux *shared.ManagementMux, repo orchestration.Repository) {
	for kind, route := range map[string]shared.ManagementRoute{"image": shared.PostWorkItemImage, "data": shared.PostWorkItemData} {
		route.Register(mux, s.workImagesAction(kind, repo))
	}
}

func (s *Server) workImagesAction(kind string, repo orchestration.Repository) http.HandlerFunc {
	return handleRequest(func(w http.ResponseWriter, r *http.Request) error {
		var in workImageInput
		if !decodeRouteBody(w, r, &in) || !s.AuthorizeProject(w, r, in.ProjectID) {
			return nil
		}
		if !shared.ValidProjectFile(in.Path) || !shared.ValidID(in.AttemptID) {
			shared.Error(w, 400, "INVALID_PROJECT_FILE")
			return nil
		}
		ext := strings.ToLower(path.Ext(in.Path))
		allowed := false
		limit := shared.HandoffLimit
		if kind == "data" {
			allowed = ext == ".csv" || ext == ".json"
			limit = 256 << 10
		} else {
			switch ext {
			case ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif":
				allowed = true
			}
		}
		if !allowed {
			shared.Error(w, 400, "INVALID_PROJECT_FILE")
			return nil
		}
		item, err := repo.Work(r.Context(), in.ProjectID, r.PathValue("id"))
		if err != nil {
			return workFailure.wrap(err)
		}
		record, readErr := repo.Attempt(r.Context(), in.ProjectID, item.ID, in.AttemptID)
		if readErr != nil || !ownsAttempt(principalFrom(r), item, record) {
			return notFound
		}
		workspace := item.WorkspaceID
		historical := item.LatestAttemptID != in.AttemptID
		if historical || reviewImagePath.MatchString(in.Path) {
			// An earlier reply can only read the write-once review images
			// named for its own follow-up specification.
			if kind != "image" || !reviewImagePath.MatchString(in.Path) {
				shared.Error(w, 404, "OUTPUT_NOT_RETAINED")
				return nil
			}
			attempt := record
			specification, isFollowup := strings.CutSuffix(attempt.SpecificationPath, ".md")
			if !isFollowup || !strings.HasPrefix(in.Path, specification+"-screenshot-") {
				shared.Error(w, 404, "OUTPUT_NOT_RETAINED")
				return nil
			}
			if attempt.ProjectSaved {
				data, err := projectfiles.ReadArchive(r.Context(), s.cfg.ProjectFiles, inputKey(in.ProjectID, in.Path))
				if err != nil || len(data) > limit {
					return notFound
				}
				_, format, err := image.DecodeConfig(bytes.NewReader(data))
				if err != nil || "."+format != ext {
					return notFound
				}
				w.Header().Set("Cache-Control", "private, no-store")
				shared.JSON(w, 200, shared.FileHandoff{Path: in.Path, Content: data})
				return nil
			}
			workspace = attempt.WorkspaceID
		}
		return s.readWorkImage(w, r, workspace, in, item, historical, limit, ext)

	})
}

type workImageInput struct {
	ProjectID string `json:"project_id"`
	AttemptID string `json:"attempt_id"`
	Path      string `json:"path"`
}

func (s *Server) readWorkImage(w http.ResponseWriter, r *http.Request, workspace string, in workImageInput, item shared.WorkItem, historical bool, limit int, ext string) error {
	ws, err := s.Store.Workspace(r.Context(), workspace)
	if err != nil || !s.workspaceInProject(ws, in.ProjectID) {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil
	}
	unlock := s.operations.Lock(ws.ID)
	defer unlock()
	if err := s.Service.Refresh(r.Context(), &ws); err != nil {
		shared.Error(w, 503, "WORKSPACE_UNAVAILABLE")
		return nil
	}
	if !ws.Ready {
		shared.Error(w, 409, "WORKSPACE_STOPPED")
		return nil
	}
	body, _ := json.Marshal(shared.FileHandoff{Path: in.Path})
	endpoint := "/v1/files/read"
	if !historical && !strings.HasPrefix(in.Path, "work-requests/") && item.FileSpace == "worktree" {
		endpoint = item.CheckoutEndpoint("/v1/files/inspect")
		body, _ = json.Marshal(map[string]string{"path": in.Path})
	}
	status, data, err := s.Runtime.Agent(r.Context(), ws.ID, "POST", endpoint, body)
	if err != nil {
		shared.Error(w, 503, "WORKSPACE_UNAVAILABLE")
		return nil
	}
	if status != 200 {
		shared.Error(w, status, "FILE_UNAVAILABLE")
		return nil
	}
	var file shared.FileHandoff
	if json.Unmarshal(data, &file) != nil || file.Path != in.Path || len(file.Content) > limit {
		shared.Error(w, 503, "FILE_UNAVAILABLE")
		return nil
	}
	if historical {
		_, format, err := image.DecodeConfig(bytes.NewReader(file.Content))
		if err != nil || "."+format != ext {
			shared.Error(w, 503, "FILE_UNAVAILABLE")
			return nil
		}
	}
	shared.JSON(w, 200, file)
	return nil
}
