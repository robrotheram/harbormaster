package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func (s *Server) workHistory(repo orchestration.Repository, live bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		project, ok := s.ProjectForRequest(w, r, r.URL.Query().Get("project_id"))
		if !ok {
			return
		}
		if project == "" {
			shared.Error(w, 400, "PROJECT_REQUIRED")
			return
		}
		ctx := r.Context()
		attempt, err := repo.Attempt(ctx, project, r.PathValue("id"), r.PathValue("attempt"))
		if err != nil {
			workFailure.write(w, err)
			return
		}
		if !s.canReadWorkChat(r, project, attempt) {
			shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
			return
		}
		w.Header().Set("Cache-Control", "private, no-store")
		if !shared.ValidID(attempt.WorkspaceID) || (!live || attempt.TaskID != "") && !shared.ValidID(attempt.TaskID) {
			shared.Error(w, 409, "HISTORY_UNAVAILABLE")
			return
		}
		ws, err := s.Store.Workspace(ctx, attempt.WorkspaceID)
		if errors.Is(err, store.ErrNotFound) {
			// Attempt provenance survives workspace deletion.
			ws = shared.Workspace{ID: attempt.WorkspaceID, State: "DELETED"}
		} else if err != nil || !s.workspaceInProject(ws, project) {
			shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
			return
		}
		if live {
			if attempt.TaskID != "" && (ws.State == "DELETED" || ws.State == "STOPPED") {
				shared.WriteHTTPError(w, historyUnavailable, historyUnavailable)
				return
			}
			s.streamWorkHistory(w, r, repo, project, attempt)
			return
		}
		s.serveHistoryPage(w, r, ws, project, attempt.TaskID)
	}
}

func (s *Server) streamWorkHistory(w http.ResponseWriter, r *http.Request, repo orchestration.Repository, project string, attempt shared.WorkAttempt) {
	query := r.URL.Query()
	for key, values := range query {
		if (key != "after" && key != "project_id") || len(values) != 1 {
			requestFailure.write(w, invalidRequest)
			return
		}
	}
	filter, valid := historyFilter(query)
	if last := r.Header.Get("Last-Event-ID"); valid && last != "" {
		after, err := strconv.ParseInt(last, 10, 64)
		valid = err == nil && after >= 0
		filter.After = max(filter.After, after)
	}
	if !valid {
		requestFailure.write(w, invalidRequest)
		return
	}

	// Reconnect periodically through the dashboard to renew its session check.
	ctx, cancel := context.WithTimeout(r.Context(), time.Minute)
	defer cancel()
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "private, no-store, no-transform")
	w.Header().Set("X-Accel-Buffering", "no")
	response := http.NewResponseController(w)
	defer response.SetWriteDeadline(time.Time{})
	flush := func(frame string) bool {
		_ = response.SetWriteDeadline(time.Now().Add(15 * time.Second))
		_, err := fmt.Fprint(w, frame)
		return err == nil && response.Flush() == nil
	}
	if !flush("retry: 1000\n\n") {
		return
	}
	stream := workHistoryStream{
		server: s, repo: repo, project: project, actor: principalFrom(r),
		attempt: attempt, cursor: filter.After, flush: flush,
		// A resumed reader might already be at the last durable record.
		// Request any in-flight preview without waiting for one more.
		partials: filter.After > 0,
	}
	stream.send(ctx)
	if ctx.Err() == context.DeadlineExceeded && r.Context().Err() == nil {
		flush("event: reconnect\ndata: {}\n\n")
	}
}

func validWorkHistoryPage(page shared.HistoryPage, episode string, after int64) bool {
	last := after
	for _, record := range page.Records {
		if record.EpisodeID != episode || record.Seq <= last || record.Seq > page.HighWatermark ||
			record.SchemaVersion != 1 || !shared.ValidID(record.ID) || len(record.Content) > 32<<10 {
			return false
		}
		last = record.Seq
	}
	return page.NextAfter == 0 || (last > after && page.NextAfter == last)
}

type workHistoryStream struct {
	server              *Server
	repo                orchestration.Repository
	project             string
	actor               principal
	attempt             shared.WorkAttempt
	cursor              int64
	partial             uint64
	partials, legacy    bool
	assigned, finishing bool
	flush               func(string) bool
}

func (h *workHistoryStream) send(ctx context.Context) {
	for ctx.Err() == nil {
		// A notification cancels only this read. Always reload durable state
		// after the wakeup, including when it races an in-flight history page.
		read, leave := h.server.attemptEvents.listen(ctx, h.attempt.ID)
		more, err := h.next(read)
		changed := read.Err() != nil
		leave()
		if err != nil {
			if changed {
				continue
			}
			h.flush("event: unavailable\ndata: {}\n\n")
			return
		}
		if !more {
			return
		}
	}
}

func (h *workHistoryStream) authorize(ctx context.Context) (shared.WorkAttempt, error) {
	item, err := h.repo.Work(ctx, h.project, h.attempt.WorkItemID)
	if err != nil || !ownsAttempt(h.actor, item, h.attempt) {
		return shared.WorkAttempt{}, historyUnavailable
	}
	if err := h.server.authorizeProject(ctx, h.actor, h.project); err != nil {
		return shared.WorkAttempt{}, err
	}
	return attemptForReader(h.actor, item, h.attempt), nil
}

func (h *workHistoryStream) attemptFrame(event string, visible shared.WorkAttempt) bool {
	data, _ := json.Marshal(visible)
	return h.flush(fmt.Sprintf("event: %s\ndata: %s\n\n", event, data))
}

func (h *workHistoryStream) wait(ctx context.Context, delay time.Duration) (bool, error) {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false, ctx.Err()
	case <-timer.C:
		return h.flush(": keepalive\n\n"), nil
	}
}

func (h *workHistoryStream) next(ctx context.Context) (bool, error) {
	a, err := h.repo.Attempt(ctx, h.project, h.attempt.WorkItemID, h.attempt.ID)
	if err != nil || a.WorkItemID != h.attempt.WorkItemID || a.ID != h.attempt.ID || a.WorkspaceID != h.attempt.WorkspaceID ||
		h.attempt.TaskID != "" && a.TaskID != h.attempt.TaskID ||
		a.TaskID != "" && !shared.ValidID(a.TaskID) {
		return false, historyUnavailable
	}
	h.attempt = a
	active := shared.Active(a.State) || a.State == "dispatching" || a.State == "blocked"
	if !h.assigned || h.finishing && active {
		visible, err := h.authorize(ctx)
		if err != nil {
			return false, err
		}
		if a.TaskID == "" && !active {
			// Dispatch failed or was cancelled before a worker accepted it.
			h.attemptFrame("done", visible)
			return false, nil
		}
		if a.TaskID == "" || h.finishing {
			return h.wait(ctx, 2*time.Second)
		}
		// This also binds the task if assignment raced the initial request.
		if !h.attemptFrame("attempt", visible) {
			return false, nil
		}
		h.assigned = true
	}

	started := time.Now()
	page, err := h.page(ctx, active)
	if err != nil || !validWorkHistoryPage(page, a.TaskID, h.cursor) {
		return false, historyUnavailable
	}
	visible, err := h.authorize(ctx)
	if err != nil {
		return false, err
	}

	if part := page.Partial; part != nil {
		if !active || !h.partials || part.EpisodeID != a.TaskID || part.Revision <= h.partial || len(part.Content) > 32<<10 {
			return false, historyUnavailable
		}
		h.partial = part.Revision
	}
	for _, record := range page.Records {
		h.cursor = record.Seq
		switch record.Kind {
		case "run.completed", "run.cancelled", "run.failed":
			if active && !h.finishing {
				h.finishing = true
				// A full channel is safe. Periodic reconciliation also handles
				// workers that cannot emit a terminal history record.
				h.server.attemptEvents.schedule(attemptTarget{project: h.project, work: a.WorkItemID, id: a.ID, completion: true})
			}
		}
	}
	if len(page.Records) > 0 || page.CaptureLimited || page.Partial != nil {
		data, _ := json.Marshal(map[string]any{"page": page, "workspace_id": a.WorkspaceID, "project_id": h.project})
		if !h.flush(fmt.Sprintf("id: %d\nevent: history\ndata: %s\n\n", h.cursor, data)) {
			return false, nil
		}
	}
	if !active && page.NextAfter == 0 {
		// Only an authoritative terminal attempt followed by a non-waiting
		// final drain can release the client's composer.
		h.attemptFrame("done", visible)
		return false, nil
	}
	if len(page.Records) == 0 && page.Partial == nil {
		// Older workers ignore the wait parameter. Never spin on an empty page.
		return h.wait(ctx, max(0, time.Second-time.Since(started)))
	}
	return true, nil
}

func (h *workHistoryStream) page(ctx context.Context, active bool) (shared.HistoryPage, error) {
	q := url.Values{"episode": {h.attempt.TaskID}, "after": {strconv.FormatInt(h.cursor, 10)}}
	if active {
		q.Set("wait", "1")
		if h.partials {
			q.Set("partial_after", strconv.FormatUint(h.partial, 10))
		}
	}
	ctx, stop := context.WithTimeout(ctx, shared.HistoryWait+3*time.Second)
	defer stop()
	page, err := h.server.workerHistory(ctx, h.attempt.WorkspaceID, q)
	if err != nil && ctx.Err() == nil && q.Has("partial_after") {
		// A new worker may sit behind a controller that predates previews.
		h.legacy = true
		q.Del("partial_after")
		page, err = h.server.workerHistory(ctx, h.attempt.WorkspaceID, q)
	}
	if page.Partial != nil && !q.Has("partial_after") {
		return shared.HistoryPage{}, historyUnavailable
	}
	h.partials = page.PartialSupported && !h.legacy
	return page, err
}
