package api

import (
	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/shared"
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestWorkHistoryStreamsThroughDashboardAndResumes(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	release := make(chan struct{})
	var once sync.Once
	finish := func() { once.Do(func() { close(release) }) }
	inference := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
			fmt.Fprint(w, `{"choices":[{"message":{"role":"assistant","content":"streamed reply"}}]}`)
		case <-r.Context().Done():
		}
	}))
	t.Cleanup(inference.Close)
	t.Cleanup(finish)
	rt.upstream = inference.URL
	project := domainProject(t, s, "stream-project")
	foreign := domainProject(t, s, "stream-foreign")
	var item shared.WorkItem
	res := request(t, s, "POST", "/v1/work-items", fmt.Sprintf(`{"project_id":%q,"instruction":"streamed request","kind":"research","idempotency_key":"stream-create"}`, project.ID))
	if res.Code != 201 || json.Unmarshal(res.Body.Bytes(), &item) != nil {
		t.Fatal(res.Code, res.Body.String())
	}
	var accepted shared.WorkAttempt
	res = request(t, s, "POST", "/v1/work-items/"+item.ID+"/run", fmt.Sprintf(`{"project_id":%q,"idempotency_key":"stream-run"}`, project.ID))
	if res.Code != 202 || json.Unmarshal(res.Body.Bytes(), &accepted) != nil {
		t.Fatal(res.Code, res.Body.String())
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	s.tickOrchestration(ctx)
	repo := orchestration.Repository{DB: s.Store.DB}
	attempt, err := repo.Attempt(ctx, project.ID, item.ID, accepted.ID)
	if err != nil || attempt.TaskID == "" {
		t.Fatalf("attempt not dispatched: %v", err)
	}

	ingress := dashboardIngress(t, s)
	ui := httptest.NewServer(ingress)
	defer ui.Close()
	path := ui.URL + "/ui-api/work-items/" + item.ID + "/attempts/" + attempt.ID + "/history/events?after=0&project_id="
	open := func(project, lastID string) *http.Response {
		t.Helper()
		req, err := http.NewRequestWithContext(ctx, "GET", path+project, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Last-Event-ID", lastID)
		got, err := ui.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { got.Body.Close() })
		return got
	}
	if denied := open(foreign.ID, ""); denied.StatusCode != 404 {
		t.Fatal("foreign project received stream", denied.StatusCode)
	}
	if invalid := open(project.ID, "-1"); invalid.StatusCode != 400 {
		t.Fatal("invalid cursor accepted", invalid.StatusCode)
	}
	first := open(project.ID, "")
	defer first.Body.Close()
	if first.StatusCode != 200 || first.Header.Get("Content-Type") != "text/event-stream" || !strings.Contains(first.Header.Get("Cache-Control"), "no-store") {
		t.Fatal("invalid stream response", first.StatusCode, first.Header)
	}
	reader := bufio.NewScanner(first.Body)
	var last int64
	for last == 0 {
		page := scanWorkHistory(t, reader)
		for _, record := range page.Records {
			if record.Kind == "run.started" {
				last = record.Seq
			}
		}
	}
	first.Body.Close()
	reconnected := open(project.ID, strconv.FormatInt(last, 10))
	defer reconnected.Body.Close()
	finish()
	reader = bufio.NewScanner(reconnected.Body)
	for {
		page := scanWorkHistory(t, reader)
		for _, record := range page.Records {
			if record.Seq <= last || record.EpisodeID != attempt.TaskID {
				t.Fatal("stream replayed earlier or foreign history", record.Seq)
			}
			if record.Kind == "assistant.message" {
				if record.Content != "streamed reply" {
					t.Fatal("incorrect streamed reply")
				}
				return
			}
		}
	}
}

func scanWorkEvent(t *testing.T, scanner *bufio.Scanner) (string, string) {
	t.Helper()
	var event string
	for scanner.Scan() {
		if name, ok := strings.CutPrefix(scanner.Text(), "event: "); ok {
			event = name
		}
		if payload, ok := strings.CutPrefix(scanner.Text(), "data: "); ok {
			return event, payload
		}
	}
	t.Fatal("stream closed before event arrived", scanner.Err())
	return "", ""
}

func scanWorkHistory(t *testing.T, scanner *bufio.Scanner) shared.HistoryPage {
	t.Helper()
	for {
		event, payload := scanWorkEvent(t, scanner)
		if event == "attempt" {
			continue
		}
		if event == "history" {
			var value struct{ Page shared.HistoryPage }
			if err := json.Unmarshal([]byte(payload), &value); err != nil || value.Page.SchemaVersion != 1 {
				t.Fatalf("invalid history frame: %s", payload)
			}
			return value.Page
		}
		t.Fatal("unexpected history event", event, payload)
	}
}

func queuedConversation(t *testing.T, s *Server) (string, shared.WorkAttempt) {
	t.Helper()
	project := domainProject(t, s, "queued-history").ID
	item := createWork(t, s, fmt.Sprintf(`{"project_id":%q,"empty_thread":true,"kind":"software","idempotency_key":"history-create"}`, project), 201)
	a := doJSON[shared.WorkAttempt](t, s, "POST", "/v1/work-items/"+item.ID+"/continue", fmt.Sprintf(`{"project_id":%q,"instruction":"Test streaming","idempotency_key":"history-send"}`, project), 202)
	if a.TaskID != "" || a.State != "queued" {
		t.Fatal("expected queued attempt", a)
	}
	return project, a
}

// Exercise two clients that open before dispatch. Drive only targeted
// reconciliation so a periodic tick cannot conceal a missed terminal wake.
func TestWorkHistoryFollowsQueuedAttemptAndConfirmsCompletion(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	project, a := queuedConversation(t, s)
	ingress := httptest.NewServer(dashboardIngress(t, s))
	defer ingress.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	path := "/work-items/" + a.WorkItemID + "/attempts/" + a.ID + "/history"
	query := "?project_id=" + project + "&after=0"
	checkStatus(t, request(t, s, "GET", "/v1"+path+query, ""), 409)
	var readers []*bufio.Scanner
	for range 2 {
		req, err := http.NewRequestWithContext(ctx, "GET", ingress.URL+"/ui-api"+path+"/events"+query, nil)
		if err != nil {
			t.Fatal(err)
		}
		res, err := ingress.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != 200 {
			t.Fatal("queued SSE", res.StatusCode)
		}
		readers = append(readers, bufio.NewScanner(res.Body))
	}
	repo := s.workRepository()
	service := s.scheduler(repo)
	reconcile := func(completion bool) {
		t.Helper()
		select {
		case target := <-s.attemptEvents.ready:
			if target != (attemptTarget{project: project, work: a.WorkItemID, id: a.ID, completion: completion}) {
				t.Fatal("wrong reconciliation", target)
			}
			if err := repo.TickAttempt(ctx, &service, target.project, target.work, target.id); err != nil {
				t.Fatal(err)
			}
			s.attemptEvents.handled(target)
		case <-ctx.Done():
			t.Fatal("no targeted reconciliation", completion)
		}
	}

	reconcile(false)
	assigned, err := repo.Attempt(ctx, project, a.WorkItemID, a.ID)
	if err != nil || assigned.TaskID == "" {
		t.Fatal("no task assigned", err)
	}
	readAttempt := func(reader *bufio.Scanner, want string) shared.WorkAttempt {
		t.Helper()
		event, payload := scanWorkEvent(t, reader)
		var got shared.WorkAttempt
		if event != want || json.Unmarshal([]byte(payload), &got) != nil || got.ID != a.ID || got.WorkItemID != a.WorkItemID || got.TaskID != assigned.TaskID || got.ChatAccess != "owner" || got.ChatOwnerID != "" {
			t.Fatal("incorrect attempt frame", want, event, payload)
		}
		return got
	}
	for _, reader := range readers {
		readAttempt(reader, "attempt")
		var reply, terminal bool
		for !terminal {
			page := scanWorkHistory(t, reader)
			for _, record := range page.Records {
				if record.EpisodeID != assigned.TaskID {
					t.Fatal("foreign record")
				}
				if record.Kind == "assistant.message" {
					reply = true
				}
				if record.Kind == "run.completed" {
					terminal = true
				}
			}
		}
		if !reply {
			t.Fatal("missing answer")
		}
	}
	if len(s.attemptEvents.ready) != 1 {
		t.Fatal("duplicate completion hints")
	}
	reconcile(true)
	for _, reader := range readers {
		if got := readAttempt(reader, "done"); got.State != "awaiting_review" {
			t.Fatal("premature completion", got.State)
		}
	}
}

func TestWorkHistoryDispatchCancelledWithoutTask(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	project, a := queuedConversation(t, s)
	if _, err := s.workRepository().CancelWork(t.Context(), project, a.WorkItemID, s.now()); err != nil {
		t.Fatal(err)
	}
	s.tickOrchestration(t.Context())
	result := request(t, s, "GET", "/v1/work-items/"+a.WorkItemID+"/attempts/"+a.ID+"/history/events?project_id="+project+"&after=0", "")
	checkStatus(t, result, 200)
	event, payload := scanWorkEvent(t, bufio.NewScanner(result.Body))
	var got shared.WorkAttempt
	if event != "done" || json.Unmarshal([]byte(payload), &got) != nil || got.ID != a.ID || got.State != "cancelled" || got.TaskID != "" || got.ChatAccess != "owner" || got.ChatOwnerID != "" {
		t.Fatal(event, payload)
	}
}

func TestWorkHistoryPreviewUsesIndependentCursor(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	project, a := queuedConversation(t, s)
	s.tickOrchestration(t.Context())
	assigned, err := s.workRepository().Attempt(t.Context(), project, a.WorkItemID, a.ID)
	if err != nil || assigned.TaskID == "" {
		t.Fatal("no task assigned", err)
	}

	var frame string
	h := workHistoryStream{server: s, repo: s.workRepository(), actor: principal{admin: true}, project: project, attempt: assigned, cursor: 12, partials: true, flush: func(data string) bool { frame = data; return true }}
	part := shared.HistoryPartial{EpisodeID: assigned.TaskID, Revision: 2, Content: "A preview"}
	rt.onAgent = func(_ context.Context, id, method, path string, _ []byte) (int, []byte, error) {
		if id != assigned.WorkspaceID || method != "GET" || !strings.Contains(path, "after=12&") || !strings.Contains(path, "partial_after="+strconv.FormatUint(h.partial, 10)+"&") {
			t.Fatal("invalid preview request", id, method, path)
		}
		data, _ := json.Marshal(shared.HistoryPage{SchemaVersion: 1, PartialSupported: true, Partial: &part})
		return 200, data, nil
	}
	if more, err := h.next(t.Context()); err != nil || !more || h.partial != 2 || h.cursor != 12 || !strings.Contains(frame, "id: 12\nevent: history") || !strings.Contains(frame, "A preview") {
		t.Fatal("invalid preview event", frame, err)
	}
	for _, invalid := range []shared.HistoryPartial{
		part,
		{EpisodeID: "other", Revision: 3, Content: "wrong episode"},
		{EpisodeID: assigned.TaskID, Revision: 4, Content: strings.Repeat("x", 32769)},
	} {
		part = invalid
		frame = ""
		if _, err := h.next(t.Context()); err == nil || frame != "" || h.partial != 2 || h.cursor != 12 {
			t.Fatal("accepted invalid preview")
		}
	}
}

func TestWorkHistoryFallsBackThroughOlderController(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	h := workHistoryStream{server: s, attempt: shared.WorkAttempt{WorkspaceID: "ws_one", TaskID: "task_one"}, partials: true, cursor: 15}
	calls := 0
	rt.onAgent = func(_ context.Context, id, method, path string, _ []byte) (int, []byte, error) {
		calls++
		if strings.Contains(path, "partial_after=") {
			if calls != 1 {
				t.Fatal("repeated unsupported query")
			}
			return 400, nil, nil
		}
		return 200, []byte(`{"schema_version":1,"partial_supported":true,"records":[]}`), nil
	}
	for range 2 {
		if _, err := h.page(t.Context(), true); err != nil {
			t.Fatal(err)
		}
	}
	if calls != 3 {
		t.Fatal("unexpected fallback count", calls)
	}
}
