package api

import (
	"context"
	"crypto/sha256"

	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

var historyUnavailable = shared.CodedError{Status: http.StatusConflict, Code: "HISTORY_UNAVAILABLE"}

func (s *Server) readHistory(ctx context.Context, ws shared.Workspace, q url.Values, filter store.HistoryFilter) (shared.HistoryPage, *store.HistoryCacheState, error) {
	failure := historyUnavailable
	if ws.State == "STOPPED" {
		page, state, err := s.Store.CachedHistory(ctx, ws.ID, filter)
		if err == nil {
			return page, &state, nil
		}
	}
	liveCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	if err := s.Service.Refresh(liveCtx, &ws); err == nil {
		if ws.Ready {
			if page, err := s.workerHistory(liveCtx, ws.ID, q); err == nil {
				return page, nil, nil
			}
		} else {
			failure = shared.CodedError{Status: http.StatusConflict, Code: "HISTORY_WORKSPACE_STOPPED"}
		}
	}
	page, state, err := s.Store.CachedHistory(ctx, ws.ID, filter)
	if errors.Is(err, store.ErrNotFound) {
		return page, nil, failure
	}
	if err != nil {
		return page, nil, storageUnavailable
	}
	return page, &state, nil
}

func (s *Server) workerHistory(ctx context.Context, workspace string, q url.Values) (shared.HistoryPage, error) {
	page, blocked, err := s.workerHistoryPrefix(ctx, workspace, q)
	if blocked > 0 {
		return shared.HistoryPage{}, historyUnavailable
	}
	return page, err
}

func (s *Server) workerHistoryPrefix(ctx context.Context, workspace string, q url.Values) (shared.HistoryPage, int64, error) {
	var page shared.HistoryPage
	q.Set("history", "1")
	q.Set("limit", "20")
	code, b, err := s.Runtime.Agent(ctx, workspace, "GET", "/v1/tasks?"+q.Encode(), nil)
	var wire struct {
		*shared.HistoryPage
		Records []json.RawMessage `json:"records"`
	}
	wire.HistoryPage = &page
	if err != nil || code != 200 || len(b) > store.WorkerMetadataResponseLimit || json.Unmarshal(b, &wire) != nil || page.SchemaVersion != 1 || len(wire.Records) > 20 || page.HighWatermark < 0 || page.NextAfter < 0 || page.NextBefore < 0 {
		return page, 0, historyUnavailable
	}
	page.Records = make([]shared.HistoryRecord, 0, len(wire.Records))
	for _, raw := range wire.Records {
		if len(raw) > store.WorkerMetadataRecordLimit {
			return page, int64(len(raw)), nil
		}
		var record shared.HistoryRecord
		if json.Unmarshal(raw, &record) != nil {
			return page, 0, historyUnavailable
		}
		record.Purpose = ""
		page.Records = append(page.Records, record)
	}
	return page, 0, nil
}
func (s *Server) serveHistoryPage(w http.ResponseWriter, r *http.Request, ws shared.Workspace, project, episode string) {
	q := r.URL.Query()
	if episode != "" {
		q.Set("episode", episode)
	}
	filter, valid := historyFilter(q)
	if !valid {
		requestFailure.write(w, invalidRequest)
		return
	}
	for k := range q {
		switch k {
		case "episode", "after", "before", "until", "order":
		default:
			q.Del(k)
		}
	}
	var page shared.HistoryPage
	var cache *store.HistoryCacheState
	var err error
	if ws.State == "DELETED" {
		var state store.HistoryCacheState
		page, state, err = s.Store.CachedHistory(r.Context(), ws.ID, filter)
		cache = &state
		if errors.Is(err, store.ErrNotFound) {
			err = historyUnavailable
		}
	} else {
		page, cache, err = s.readHistory(r.Context(), ws, q, filter)
	}
	if err != nil {
		shared.WriteHTTPError(w, err, historyUnavailable)
		return
	}
	ratings, err := s.Store.HistoryFeedback(r.Context(), ws.ID)
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	purposes, err := s.Store.HistoryPurposes(r.Context(), ws.ID)
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	for i := range page.Records {
		page.Records[i].Purpose = purposes[page.Records[i].EpisodeID]
	}
	if episode != "" {
		for _, record := range page.Records {
			if record.EpisodeID != episode {
				shared.Error(w, 503, "HISTORY_UNAVAILABLE")
				return
			}
		}
		rating, hasRating := ratings[episode]
		clear(ratings)
		if hasRating {
			ratings[episode] = rating
		}
	}
	w.Header().Set("Cache-Control", "private, no-store")
	shared.JSON(w, 200, map[string]any{"page": page, "cache": cache, "ratings": ratings, "workspace_id": ws.ID, "project_id": project})
}

func (s *Server) registerHistory(mux *shared.ManagementMux) {
	s.registerProjectAudit(mux)
	shared.GetWorkspaceHistory.Register(mux, s.getWorkspaceHistory)
	shared.PostWorkspaceHistoryPurpose.Register(mux, handleRequest(s.postWorkspaceHistoryPurpose))
	shared.PostWorkspaceHistoryFeedback.Register(mux, handleRequest(s.postWorkspaceHistoryFeedback))
	shared.GetWorkspaceHistoryExport.Register(mux, handleRequest(s.getWorkspaceHistoryExport))
}

func (s *Server) getWorkspaceHistory(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.privateWorkspace(w, r)
	if !ok {
		return
	}
	s.serveHistoryPage(w, r, ws, ws.ProjectID, "")
}

func (s *Server) postWorkspaceHistoryPurpose(w http.ResponseWriter, r *http.Request) error {
	if !s.admin(w, r) {
		return nil
	}
	ws, ok := s.privateWorkspace(w, r)
	if !ok {
		return nil
	}
	var in struct {
		Episode string `json:"episode_id"`
		Purpose string `json:"purpose"`
	}
	if !decodeRouteBody(w, r, &in) {
		return nil
	}
	if !shared.ValidID(in.Episode) || (in.Purpose != "test" && in.Purpose != "normal") {
		return invalidRequest
	}
	page, _, e := s.readHistory(r.Context(), ws, url.Values{"episode": {in.Episode}}, store.HistoryFilter{Episode: in.Episode})
	if e != nil {
		shared.WriteHTTPError(w, e, historyUnavailable)
		return nil
	}
	exists := false
	for _, v := range page.Records {
		exists = exists || v.EpisodeID == in.Episode
	}
	if !exists {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil
	}
	if err := s.Store.SaveHistoryPurpose(r.Context(), ws.ID, in.Episode, in.Purpose); err != nil {
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, map[string]string{"episode_id": in.Episode, "purpose": in.Purpose})
	return nil
}

func (s *Server) postWorkspaceHistoryFeedback(w http.ResponseWriter, r *http.Request) error {
	if !s.admin(w, r) {
		return nil
	}
	ws, ok := s.privateWorkspace(w, r)
	if !ok {
		return nil
	}
	var in struct {
		Episode string `json:"episode_id"`
		Rating  *int   `json:"rating"`
	}
	if !decodeRouteBody(w, r, &in) {
		return nil
	}
	if !shared.ValidID(in.Episode) || in.Rating == nil || *in.Rating < -1 || *in.Rating > 1 {
		return invalidRequest
	}
	page, _, e := s.readHistory(r.Context(), ws, url.Values{"episode": {in.Episode}}, store.HistoryFilter{Episode: in.Episode})
	if e != nil {
		shared.WriteHTTPError(w, e, historyUnavailable)
		return nil
	}
	if len(page.Records) == 0 {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil
	}
	v, e := s.Store.SaveHistoryFeedback(r.Context(), ws.ID, in.Episode, *in.Rating)
	if e != nil {
		return storageFailure.wrap(e)
	}
	shared.JSON(w, 200, v)
	return nil
}

func (s *Server) getWorkspaceHistoryExport(w http.ResponseWriter, r *http.Request) error {
	ws, ok := s.privateWorkspace(w, r)
	if !ok {
		return nil
	}
	page, cache, e := s.readHistory(r.Context(), ws, url.Values{}, store.HistoryFilter{})
	if e != nil {
		shared.WriteHTTPError(w, e, historyUnavailable)
		return nil
	}
	ratings, e := s.Store.HistoryFeedback(r.Context(), ws.ID)
	if e != nil {
		return storageFailure.wrap(e)
	}
	purposes, e := s.Store.HistoryPurposes(r.Context(), ws.ID)
	if e != nil {
		return storageFailure.wrap(e)
	}
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("Content-Disposition", `attachment; filename="`+ws.ID+`-history.jsonl"`)
	w.Header().Set("Cache-Control", "no-store")
	enc := json.NewEncoder(w)
	until := page.HighWatermark
	after := int64(0)
	count := 0
	digest := sha256.New()
	if enc.Encode(map[string]any{"type": "manifest", "schema_version": 1, "export_id": shared.NewID("export_"), "workspace_id": ws.ID, "project_id": ws.ProjectID, "exported_at": time.Now().UTC(), "high_watermark": until, "capture_limited": page.CaptureLimited, "cache": cache, "bytes_used": page.BytesUsed, "private_reasoning_excluded": true, "redaction": "best_effort_known_credentials", "feedback_source": "local_operator_only", "purpose_source": "operator_annotation", "agent_kind": ws.AgentKind, "runtime_type": ws.RuntimeType, "branch": ws.Branch}) != nil {
		return nil
	}
	for {
		for _, v := range page.Records {
			v.Purpose = purposes[v.EpisodeID]
			if v.Seq <= after || v.Seq > until {
				enc.Encode(map[string]any{"type": "export_error", "code": "HISTORY_CURSOR_INVALID"})
				return nil
			}
			item := map[string]any{"type": "record", "schema_version": 1, "workspace_id": ws.ID, "project_id": ws.ProjectID, "record": v}
			if rating, ok := ratings[v.EpisodeID]; ok {
				item["operator_feedback"] = rating
			}
			b, _ := json.Marshal(item)
			b = append(b, '\n')
			if _, e = w.Write(b); e != nil {
				return nil
			}
			digest.Write(b)
			after = v.Seq
			count++
		}
		if page.NextAfter == 0 {
			break
		}
		if page.NextAfter != after {
			enc.Encode(map[string]any{"type": "export_error", "code": "HISTORY_CURSOR_INVALID"})
			return nil
		}
		if cache != nil {
			page, _, e = s.Store.CachedHistory(r.Context(), ws.ID, store.HistoryFilter{After: after, Until: until})
		} else {
			page, e = s.workerHistory(r.Context(), ws.ID, url.Values{"after": {strconv.FormatInt(after, 10)}, "until": {strconv.FormatInt(until, 10)}})
		}
		if e != nil {
			enc.Encode(map[string]any{"type": "export_error", "code": "HISTORY_UNAVAILABLE"})
			return nil
		}
	}
	if after != until {
		enc.Encode(map[string]any{"type": "export_error", "code": "HISTORY_CURSOR_INVALID"})
		return nil
	}
	enc.Encode(map[string]any{"type": "export_complete", "records": count, "high_watermark": until, "sha256": hex.EncodeToString(digest.Sum(nil))})
	return nil
}
