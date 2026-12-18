package api

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"

	"agent-workbench/internal/shared"
)

type datasetUploader interface {
	UploadDataset(context.Context, string, string, io.Reader) (int, []byte, error)
}

func (s *Server) registerAnalysis(mux *shared.ManagementMux) {
	shared.GetProjectAnalysisDatasets.Register(mux, s.projectDatasets)
	shared.PostProjectAnalysisDatasetsUpload.Register(mux, s.projectDatasets)
	shared.GetProjectAnalysisDatasetSchema.Register(mux, s.projectDatasets)
	shared.PostProjectAnalysisDatasetPreview.Register(mux, s.projectDatasets)
	shared.GetWorkspaceAnalysisDatasets.Register(mux, s.analysis)
	shared.PostWorkspaceAnalysisDatasetsUpload.Register(mux, s.analysis)
	shared.GetWorkspaceAnalysisDatasetSchema.Register(mux, s.analysis)
	shared.PostWorkspaceAnalysisDatasetPreview.Register(mux, s.analysis)
	shared.GetWorkspaceAnalysisArtifact.Register(mux, s.analysis)
	shared.GetWorkspaceAnalysisArtifacts.Register(mux, s.analysis)
	shared.PostWorkspaceAnalysisArtifactData.Register(mux, s.analysis)
	shared.PostWorkspaceAnalysisArtifactDelete.Register(mux, s.analysis)
	shared.GetProjectAnalysisSavedVisualizations.Register(mux, s.savedVisualizations)
	shared.PostProjectAnalysisSavedVisualizations.Register(mux, s.savedVisualizations)
	shared.GetProjectAnalysisVisualizationDetails.Register(mux, s.visualizationDetails)
	shared.PostProjectAnalysisVisualizationDetails.Register(mux, s.visualizationDetails)
}

// The worker supplies DuckDB, never the namespace or storage identity.
// Resolve the caller's agent on each request, including after replacement.
func (s *Server) projectDatasets(w http.ResponseWriter, r *http.Request) {
	project := r.PathValue("id")
	if !s.AuthorizeProject(w, r, project) {
		return
	}
	if s.cfg.SharedWorkspaceID != "" {
		shared.Error(w, 409, "PROJECT_ISOLATED_WORKERS_REQUIRED")
		return
	}
	if requested := r.URL.Query().Get("project_id"); requested != "" && requested != project {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return
	}
	route := "/v1/analysis/" + strings.TrimPrefix(r.URL.Path, "/v1/projects/"+project+"/analysis/")
	body, ok := analysisRequest(w, r, route)
	if !ok {
		return
	}
	ws, _, err := s.createWorkspace(r.Context(), principalFrom(r), workspaceCreate{Project: project, ProjectAgent: true})
	if err != nil {
		requestFailure.write(w, err)
		return
	}
	release := s.operations.Lock(ws.ID)
	ws, err = s.Store.Workspace(r.Context(), ws.ID)
	if err != nil || ws.ProjectID != project || ws.Shared || !ws.ProjectAgent {
		release()
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return
	}
	err = s.Service.ObserveTask(r.Context(), &ws)
	release()
	if err != nil {
		runtimeFailure.write(w, err)
		return
	}
	if !ws.ProjectDatasets {
		shared.Error(w, 409, "PROJECT_DATASETS_UNAVAILABLE")
		return
	}
	s.forwardAnalysis(w, r, ws.ID, route, body)
}

func (s *Server) analysis(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.workspace(w, r)
	if !ok {
		return
	}
	p := principalFrom(r)
	if strings.HasSuffix(r.URL.Path, "/delete") && !p.admin && p.human.ID == "" {
		shared.Error(w, 403, "FORBIDDEN")
		return
	}
	if ws.Shared && !p.admin {
		shared.Error(w, 409, "PROJECT_ISOLATED_WORKERS_REQUIRED")
		return
	}
	if project := r.URL.Query().Get("project_id"); project != "" && project != ws.ProjectID {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return
	}
	suffix, _ := strings.CutPrefix(r.URL.Path, "/v1/workspaces/"+ws.ID+"/analysis/")
	route := "/v1/analysis/" + suffix
	body, ok := analysisRequest(w, r, route)
	if !ok {
		return
	}
	s.forwardAnalysis(w, r, ws.ID, route, body)
}

// Validate before allocating an agent. Uploads remain streamed.
func analysisRequest(w http.ResponseWriter, r *http.Request, route string) ([]byte, bool) {
	if !shared.AnalysisAgentRoute(r.Method, route) {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil, false
	}
	if route == shared.AnalysisUploadPath {
		name := r.URL.Query()["name"]
		if len(name) != 1 || !shared.AnalysisFilename(name[0]) || r.Header.Get("Content-Type") != "application/octet-stream" {
			shared.Error(w, 400, "INVALID_DATASET_UPLOAD")
			return nil, false
		}
		if r.ContentLength > shared.AnalysisUploadLimit {
			shared.Error(w, 413, "DATASET_TOO_LARGE")
			return nil, false
		}
		return nil, true
	}
	if r.Method != http.MethodPost {
		return nil, true
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, shared.AnalysisRequestLimit))
	if err != nil || !json.Valid(body) {
		requestFailure.write(w, invalidRequest)
		return nil, false
	}
	return body, true
}

func (s *Server) forwardAnalysis(w http.ResponseWriter, r *http.Request, worker, route string, body []byte) {
	if route != shared.AnalysisUploadPath {
		s.factoryForward(w, r, worker, route, body)
		return
	}
	uploader, ok := s.Runtime.(datasetUploader)
	if !ok {
		shared.Error(w, 503, "DATASET_UPLOAD_UNAVAILABLE")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), shared.AnalysisUploadTimeout)
	defer cancel()
	route += "?name=" + url.QueryEscape(r.URL.Query().Get("name"))
	status, data, err := uploader.UploadDataset(ctx, worker, route, http.MaxBytesReader(w, r.Body, shared.AnalysisUploadLimit))
	if err != nil || status < 200 || status > 599 || !json.Valid(data) {
		shared.Error(w, 503, "DATASET_UPLOAD_UNAVAILABLE")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(data)
}
