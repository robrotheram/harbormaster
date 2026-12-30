package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"

	"agent-workbench/internal/datasources"
	"agent-workbench/internal/shared"
)

type datasetUploader interface {
	UploadDataset(context.Context, string, string, io.Reader) (int, []byte, error)
}

func (s *Server) registerAnalysis(mux *shared.ManagementMux) {
	shared.GetProjectAnalysisSources.Register(mux, s.projectDatasets)
	shared.PostProjectAnalysisSources.Register(mux, s.projectDatasets)
	shared.PostProjectAnalysisSourcesDelete.Register(mux, s.projectDatasets)
	shared.PostProjectAnalysisS3Read.Register(mux, s.projectDatasets)
	shared.PostProjectAnalysisImport.Register(mux, s.projectDatasets)
	shared.GetProjectAnalysisDatasets.Register(mux, s.projectDatasets)
	shared.PostProjectAnalysisDatasetsUpload.Register(mux, s.projectDatasets)
	shared.GetProjectAnalysisDatasetSchema.Register(mux, s.projectDatasets)
	shared.PostProjectAnalysisDatasetPreview.Register(mux, s.projectDatasets)
	shared.PostProjectAnalysisDatasetDelete.Register(mux, s.projectDatasets)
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
	var body []byte
	if r.PathValue("dataset") != "" && strings.HasSuffix(route, "/delete") {
		p := principalFrom(r)
		if !p.admin && p.human.ID == "" && !p.localOperator {
			shared.Error(w, 403, "FORBIDDEN")
			return
		}
	}
	var runImport datasources.Import
	var input struct {
		Source string               `json:"source"`
		Bucket *shared.PublicBucket `json:"bucket"`
		Target *datasources.Target  `json:"target"`
	}
	switch route {
	case "/v1/analysis/sources", "/v1/analysis/sources/delete":
		s.dataConnections(w, r)
		return
	case "/v1/analysis/s3-read":
		s.readS3(w, r, project)
		return
	case "/v1/analysis/import":
		if !decodeRouteBody(w, r, &input) {
			return
		}
		if !shared.ValidID(input.Source) {
			shared.Error(w, 400, "INVALID_REQUEST")
			return
		}
		if input.Bucket != nil {
			owner := principalFrom(r).subscriptionOwner()
			if owner == "" {
				shared.Error(w, 403, "FORBIDDEN")
				return
			}
			row, c, ok := s.openDataConnection(w, r, project, owner, input.Source)
			if !ok {
				return
			}
			// Pin the public destination the user agreed to share, even across edits.
			ref := shared.PublicBucket{Bucket: c.Bucket, Region: c.Region, URL: c.URL, PathStyle: c.PathStyle}
			if input.Target != nil || row.Kind != "s3" || !c.Anonymous || !c.Valid("s3") || ref != *input.Bucket {
				shared.Error(w, 400, "INVALID_PUBLIC_BUCKET")
				return
			}
			route = shared.AnalysisBucketPath
			body, _ = json.Marshal(ref)
			break
		}
		if input.Target != nil {
			runImport = s.personalImport(w, r, input.Source, *input.Target)
			if runImport == nil {
				return
			}
			break
		}
		runImport = s.cfg.DataSources.Resolve(project, input.Source)
		if runImport == nil {
			shared.Error(w, 404, "DATA_SOURCE_NOT_FOUND")
			return
		}
	default:
		var ok bool
		body, ok = analysisRequest(w, r, route)
		if !ok {
			return
		}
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
	if runImport != nil {
		err := runImport(r.Context(), func(name string, reader io.Reader) {
			source := ""
			if input.Target != nil && input.Target.Key != "" {
				source = input.Source
			}
			s.uploadAnalysis(w, r, ws.ID, name, reader, source)
		})
		if err != nil {
			switch {
			case errors.Is(err, datasources.ErrObjectLimit):
				shared.Error(w, 413, "DATASET_TOO_LARGE")
			case errors.Is(err, datasources.ErrLimit):
				shared.Error(w, 413, "DATA_SOURCE_LIMIT")
			case errors.Is(err, datasources.ErrEmpty):
				shared.Error(w, 422, "DATA_SOURCE_EMPTY")
			case errors.Is(err, datasources.ErrBusy):
				shared.Error(w, 429, "DATA_SOURCE_BUSY")
			default:
				shared.Error(w, 502, "DATA_SOURCE_UNAVAILABLE")
			}
		}
		return
	}
	if strings.HasSuffix(route, "/delete") && r.PathValue("dataset") != "" {
		status, out, err := s.Runtime.Agent(r.Context(), ws.ID, r.Method, route, body)
		if err != nil || !json.Valid(out) || status < 200 || status > 599 {
			shared.Error(w, 503, "RUNTIME_UNAVAILABLE")
			return
		}
		if status == http.StatusOK {
			if err := s.Store.UnlinkDataset(r.Context(), project, r.PathValue("dataset")); err != nil {
				slog.Warn("could not unlink deleted dataset")
			}
		}
		shared.JSON(w, status, json.RawMessage(out))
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
	if route == shared.AnalysisBucketPath || !shared.AnalysisAgentRoute(r.Method, route) {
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
	s.uploadAnalysis(w, r, worker, r.URL.Query().Get("name"), http.MaxBytesReader(w, r.Body, shared.AnalysisUploadLimit), "")
}

func (s *Server) uploadAnalysis(w http.ResponseWriter, r *http.Request, worker, name string, reader io.Reader, source string) {
	uploader, ok := s.Runtime.(datasetUploader)
	if !ok {
		shared.Error(w, 503, "DATASET_UPLOAD_UNAVAILABLE")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), shared.AnalysisUploadTimeout)
	defer cancel()
	route := shared.AnalysisUploadPath + "?name=" + url.QueryEscape(name)
	status, data, err := uploader.UploadDataset(ctx, worker, route, reader)
	if err != nil || status < 200 || status > 599 || !json.Valid(data) {
		shared.Error(w, 503, "DATASET_UPLOAD_UNAVAILABLE")
		return
	}
	if source != "" && status == http.StatusCreated {
		var saved struct {
			ID string `json:"dataset_id"`
		}
		if json.Unmarshal(data, &saved) == nil && shared.ValidID(saved.ID) && strings.HasPrefix(saved.ID, "dataset_") {
			if err := s.Store.LinkDataset(ctx, r.PathValue("id"), principalFrom(r).subscriptionOwner(), saved.ID, source); err != nil {
				// The snapshot already exists. Retrying the upload would duplicate it.
				slog.Warn("could not link dataset to connection", "dataset", saved.ID)
			}
		}
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(data)
}

// readS3 serves the query worker's read-only file handle. SQL stays in the
// browser and S3 credentials never leave the control plane.
func (s *Server) readS3(w http.ResponseWriter, r *http.Request, project string) {
	var input struct {
		Source string  `json:"source"`
		Key    *string `json:"key"`
		datasources.ObjectRead
	}
	w.Header().Set("Cache-Control", "private, no-store")
	if !decodeRouteBody(w, r, &input) {
		return
	}
	if !shared.ValidID(input.Source) || !input.ObjectRead.Valid() {
		shared.Error(w, 400, "INVALID_DATA_TARGET")
		return
	}
	var connection *datasources.Connection
	key := ""
	if input.Key != nil {
		owner := principalFrom(r).subscriptionOwner()
		if owner == "" {
			shared.Error(w, 403, "FORBIDDEN")
			return
		}
		row, c, ok := s.openDataConnection(w, r, project, owner, input.Source)
		if !ok {
			return
		}
		if row.Kind != "s3" {
			shared.Error(w, 404, "DATA_SOURCE_NOT_FOUND")
			return
		}
		connection = &c
		key = *input.Key
	}
	info, data, err := s.cfg.DataSources.ReadObject(r.Context(), project, input.Source, connection, key, input.ObjectRead)
	switch {
	case errors.Is(err, datasources.ErrObjectTarget):
		shared.Error(w, 400, "INVALID_DATA_TARGET")
	case errors.Is(err, datasources.ErrEmpty):
		shared.Error(w, 422, "DATA_SOURCE_EMPTY")
	case errors.Is(err, datasources.ErrBusy):
		shared.Error(w, 429, "DATA_SOURCE_BUSY")
	case err != nil:
		shared.Error(w, 502, "DATA_SOURCE_UNAVAILABLE")
	case data == nil:
		shared.JSON(w, 200, info)
	default:
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		_, _ = w.Write(data)
	}
}
