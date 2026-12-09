package api

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"mime"
	"net/http"
	"path"
	"strings"
	"time"

	"agent-workbench/internal/projectfiles"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func (s *Server) registerProjectFiles(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/projects/{id}/files", s.listProjectFiles)
	mux.HandleFunc("POST /v1/projects/{id}/files", s.saveProjectFile)
	mux.HandleFunc("POST /v1/projects/{id}/files/delete", s.deleteProjectFile)
	mux.HandleFunc("GET /v1/projects/{id}/file-versions/{version}/content", s.projectFileContent)
}

func (s *Server) projectHumanActor(w http.ResponseWriter, r *http.Request) (string, bool) {
	p, _ := r.Context().Value(principalKey{}).(principal)
	if p.human.ID == "" && !p.admin {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return "", false
	}
	if !s.AuthorizeProject(w, r, r.PathValue("id")) {
		return "", false
	}
	w.Header().Set("Cache-Control", "private, no-store")
	if p.human.ID != "" {
		return p.human.ID, true
	}
	return "operator", true
}

func (s *Server) projectFileActor(w http.ResponseWriter, r *http.Request) (string, bool) {
	actor, ok := s.projectHumanActor(w, r)
	if ok && s.cfg.ProjectFiles == nil {
		shared.Error(w, 503, "PROJECT_FILE_STORAGE_UNAVAILABLE")
		return "", false
	}
	return actor, ok
}

func validProjectFilePath(value string) bool {
	return shared.ValidProjectFile(value) && strings.Count(value, "/") < 16
}

func (s *Server) listProjectFiles(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.projectFileActor(w, r); !ok {
		return
	}
	q := r.URL.Query()
	folder, after := q.Get("folder"), q.Get("after")
	tree := q.Get("view") == "tree"
	if (tree && folder != "") || (folder != "" && !validProjectFilePath(folder)) || (after != "" && (!validProjectFilePath(after) || (!tree && strings.Contains(after, "/")))) {
		shared.Error(w, 400, "INVALID_PROJECT_FILE")
		return
	}
	const limit = 100
	var files []store.ProjectFile
	var err error
	if tree {
		files, err = s.Store.ProjectFileTree(r.Context(), r.PathValue("id"), after, limit+1)
	} else {
		files, err = s.Store.ProjectFiles(r.Context(), r.PathValue("id"), folder, after, limit+1)
	}
	if err != nil {
		projectFileError(w, err)
		return
	}
	next := ""
	if len(files) > limit {
		files = files[:limit]
		next = files[limit-1].Name
		if tree {
			next = files[limit-1].Path
		}
	}
	shared.JSON(w, 200, map[string]any{"items": files, "next": next})
}

func (s *Server) deleteProjectFile(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.projectFileActor(w, r); !ok {
		return
	}
	var in struct {
		Path string `json:"path"`
		Base string `json:"base_version"`
	}
	if !decodeRouteBody(w, r, &in) {
		return
	}
	if !validProjectFilePath(in.Path) || !shared.ValidID(in.Base) {
		shared.Error(w, 400, "INVALID_PROJECT_FILE")
		return
	}
	if err := s.Store.DeleteProjectFile(r.Context(), r.PathValue("id"), in.Path, in.Base); err != nil {
		projectFileError(w, err)
		return
	}
	shared.JSON(w, 200, map[string]bool{"deleted": true})
}

func (s *Server) saveProjectFile(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.projectFileActor(w, r)
	if !ok {
		return
	}
	var in struct {
		Path    string  `json:"path"`
		Content *[]byte `json:"content,omitempty"`
		Worker  string  `json:"worker_id,omitempty"`
		Source  string  `json:"source_path,omitempty"`
		Base    string  `json:"base_version,omitempty"`
		Key     string  `json:"idempotency_key"`
	}
	if !decodeRouteBody(w, r, &in) {
		return
	}
	if !validProjectFilePath(in.Path) || !shared.ValidKey(in.Key) ||
		(in.Base != "" && !shared.ValidID(in.Base)) ||
		(in.Content == nil && (!shared.ValidID(in.Worker) || !validProjectFilePath(in.Source))) ||
		(in.Content != nil && (in.Worker != "" || in.Source != "" || len(*in.Content) > projectfiles.MaxBytes)) {
		shared.Error(w, 400, "INVALID_PROJECT_FILE")
		return
	}
	ctx, project := r.Context(), r.PathValue("id")
	payload, _ := json.Marshal(in)
	fingerprint := sha256.Sum256(payload)
	requestFingerprint := hex.EncodeToString(fingerprint[:])
	lock := s.operations.Lock("project-files:" + project)
	defer lock()
	f, err := s.Store.ProjectFileReceipt(ctx, project, actor, in.Key, requestFingerprint)
	if err == nil {
		shared.JSON(w, 200, f)
		return
	}
	if !errors.Is(err, sql.ErrNoRows) {
		projectFileError(w, err)
		return
	}
	var content []byte
	if in.Content != nil {
		content = *in.Content
	} else {
		content, ok = s.readProjectFileSource(w, r, project, in.Worker, in.Source)
		if !ok {
			return
		}
	}
	sum := sha256.Sum256(content)
	f = store.ProjectFile{Path: in.Path, Name: path.Base(in.Path), Kind: "file", Version: shared.NewID("pf_"), Size: len(content), Digest: hex.EncodeToString(sum[:])}
	objectKey := project + "/" + f.Version
	if err = s.cfg.ProjectFiles.Put(ctx, objectKey, content); err != nil {
		projectFileError(w, err)
		return
	}
	if err = s.Store.SaveProjectFile(ctx, project, actor, in.Key, requestFingerprint, in.Base, in.Worker, in.Source, f); err != nil {
		// A commit error may be ambiguous. Only delete objects for known rejections.
		if errors.Is(err, store.ErrProjectFileConflict) || errors.Is(err, store.ErrProjectFileQuota) || errors.Is(err, sql.ErrNoRows) {
			cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
			_ = s.cfg.ProjectFiles.Delete(cleanup, objectKey)
			cancel()
		}
		projectFileError(w, err)
		return
	}
	shared.JSON(w, 201, f)
}

func (s *Server) readProjectFileSource(w http.ResponseWriter, r *http.Request, project, id, source string) ([]byte, bool) {
	unlock := s.operations.Lock(id)
	defer unlock()
	ctx := r.Context()
	ws, err := s.Store.Workspace(ctx, id)
	if err != nil || ws.ProjectID != project || s.sharedWorkspace(ws) {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil, false
	}
	o, err := s.Runtime.Inspect(ctx, id)
	if err != nil || !o.Running || !o.Ready || !o.Activity.Known || o.Activity.ActiveRuns > 0 || o.Activity.BackgroundJobs > 0 {
		shared.Error(w, 409, "WORKSPACE_NOT_IDLE")
		return nil, false
	}
	body, _ := json.Marshal(shared.FileHandoff{Path: source})
	status, data, err := s.Runtime.Agent(ctx, id, "POST", "/v1/files/read", body)
	var file shared.FileHandoff
	if err != nil || status != 200 || json.Unmarshal(data, &file) != nil || file.Path != source || len(file.Content) > projectfiles.MaxBytes {
		shared.Error(w, 409, "FILE_UNAVAILABLE")
		return nil, false
	}
	return file.Content, true
}

func (s *Server) projectFileContent(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.projectFileActor(w, r); !ok {
		return
	}
	project, version := r.PathValue("id"), r.PathValue("version")
	if !shared.ValidID(version) {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return
	}
	f, err := s.Store.ProjectFileVersion(r.Context(), project, version)
	if err != nil {
		projectFileError(w, err)
		return
	}
	body, err := s.cfg.ProjectFiles.Get(r.Context(), project+"/"+version)
	digest := sha256.Sum256(body)
	if err != nil || len(body) != f.Size || hex.EncodeToString(digest[:]) != f.Digest {
		shared.Error(w, 503, "PROJECT_FILE_STORAGE_UNAVAILABLE")
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": f.Name}))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Write(body)
}

func projectFileError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, sql.ErrNoRows):
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
	case errors.Is(err, store.ErrProjectFileConflict):
		shared.Error(w, 409, "PROJECT_FILE_CONFLICT")
	case errors.Is(err, store.ErrProjectFileQuota):
		shared.Error(w, 429, "PROJECT_FILE_QUOTA")
	default:
		shared.Error(w, 503, "PROJECT_FILE_STORAGE_UNAVAILABLE")
	}
}
