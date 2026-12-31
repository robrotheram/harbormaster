package workspace

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"agent-workbench/internal/shared"
)

const codexTurn = `{"agent_name":"/root","request_kind":"turn","thread_source":"user","turn_trigger":"exec","thread_id":"one"}`
const finalItem = `data: {"type":"response.output_item.added","item":{"id":"msg_one","type":"message","role":"assistant","phase":"final_answer"}}` + "\n\n"
const delta = `data: {"type":"response.output_text.delta","item_id":"msg_one","delta":"Visible answer so far"}` + "\n\n"

func TestCodexStreamAuthorizationAndOutput(t *testing.T) {
	t.Parallel()
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		body, _ := io.ReadAll(r.Body)
		if r.Method != "POST" || string(body) != "{}" || r.Header.Get("Authorization") != "Bearer workspace-inference" || r.Header.Get("Cookie") != "" {
			t.Error("wrong CLI request or forwarded untrusted headers")
		}
		if r.URL.Path != "/codex/responses" && r.URL.Path != "/codex/responses/compact" {
			t.Error("unregistered destination")
		}
		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		fmt.Fprint(w, finalItem+delta)
	}))
	defer upstream.Close()
	m := newTestManager(t, Config{ID: "ws_stream", HomeID: "home_one", Token: "workspace-secret", Grants: shared.WorkerGrants{Inference: "workspace-inference"}, DataDir: t.TempDir(), InferenceURL: upstream.URL})
	origin, stop := m.codexStream(t.Context(), "task_one")
	defer stop()
	if origin == upstream.URL {
		t.Skip("no dedicated Linux loopback address")
	}
	client := &http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{}}
	defer client.CloseIdleConnections()
	check := func(path, grant, metadata string, status int) {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), "POST", origin+path, strings.NewReader("{}"))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Cookie", "private")
		req.Header.Set("Thread-Id", "one")
		req.Header.Set("X-Codex-Turn-Metadata", metadata)
		req.Header.Set("Authorization", "Bearer "+grant)
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		raw, e := io.ReadAll(res.Body)
		if res.StatusCode != status || e != nil || status == 200 && string(raw) != finalItem+delta {
			t.Fatalf("CLI gateway response code=%d error=%v", res.StatusCode, e)
		}
	}
	check("/codex/responses", "workspace-secret", codexTurn, 404)
	check("/codex/responses?other=1", "workspace-inference", codexTurn, 404)
	check("/v1/tasks", "workspace-inference", codexTurn, 404)
	check("/codex/responses/compact", "workspace-inference", codexTurn, 200)
	check("/codex/responses", "workspace-inference", strings.Replace(codexTurn, "/root", "/child", 1), 200)
	if calls.Load() != 2 || partialSnapshot(m).Revision != 0 {
		t.Fatal("unexpected forwarding or non-root output captured")
	}
	check("/codex/responses", "workspace-inference", codexTurn, 200)
	page := readHistoryTest(t, m, "episode=task_one&wait=1&partial_after=0")
	if page.Partial == nil || page.Partial.EpisodeID != "task_one" || page.Partial.Content != "Visible answer so" || page.Partial.Revision != 1 || !page.PartialSupported || len(page.Records) != 0 || page.HighWatermark != 0 {
		t.Fatalf("wrong transient page: %+v", page)
	}
	if durable := readHistoryTest(t, m, "episode=task_one"); durable.Partial != nil || durable.PartialSupported || len(durable.Records) > 0 {
		t.Fatal("preview leaked into ordinary history")
	}
	for _, tc := range []struct {
		episode string
		after   uint64
	}{{"task_other", 0}, {"task_one", 1}} {
		ctx, cancel := context.WithTimeout(t.Context(), 30*time.Millisecond)
		err := m.waitForHistory(ctx, tc.episode, 0, &tc.after)
		cancel()
		if err != context.DeadlineExceeded {
			t.Fatalf("duplicate or foreign update woke history: %v", err)
		}
	}
	m.captureHistoryLine("codex", "task_one", []byte(`{"type":"item.completed","item":{"type":"agent_message","id":"item_1","text":"Final answer"}}`))
	page = readHistoryTest(t, m, "episode=task_one&wait=1&partial_after=0")
	if page.Partial != nil || len(page.Records) != 1 || page.Records[0].Content != "Final answer" {
		t.Fatal("completed text did not supersede the partial")
	}
}

func partialSnapshot(m *Manager) shared.HistoryPartial {
	m.historyNotifyMu.Lock()
	defer m.historyNotifyMu.Unlock()
	return m.historyPartial
}

func TestCodexPreviewRejectsHiddenAndMalformedEvents(t *testing.T) {
	t.Parallel()
	for _, events := range []string{
		delta,
		strings.Replace(finalItem, "final_answer", "analysis", 1) + delta,
		strings.Replace(finalItem, "assistant", "tool", 1) + delta,
		strings.Replace(finalItem, "message", "reasoning", 1) + delta,
		finalItem + strings.Replace(delta, "msg_one", "msg_other", 1),
		finalItem + strings.Replace(delta, "output_text", "reasoning_text", 1),
		finalItem + strings.Replace(delta, "output_text", "function_call_arguments", 1),
		finalItem + "data: {\n\n" + delta,
		finalItem + strings.Repeat("X", 129<<10) + "\n" + delta,
		finalItem + `data: {"type":"response.output_item.done"}` + "\n\n" + delta,
	} {
		m := &Manager{}
		c := &codexText{m: m, task: "task_one", ctx: t.Context()}
		for len(events) > 0 {
			n := min(17, len(events))
			c.Write([]byte(events[:n]))
			events = events[n:]
		}
		if m.historyPartial.Revision > 0 {
			t.Fatal("captured hidden or untrusted text")
		}
	}
}

func TestPreviewRedactsAcrossChunksAndLimitsWrites(t *testing.T) {
	t.Parallel()
	m := &Manager{cfg: Config{Token: "sensitive-token", Grants: shared.WorkerGrants{Inference: "sensitive-grant"}}}
	p := partialText{ctx: t.Context(), m: m, task: "task_one"}
	for _, piece := range []string{"Hello sensi", "tive-token and sensitive-", "grant plus sk-sensi", "tive_long_enough here "} {
		p.next = time.Time{}
		p.append(piece)
		if strings.Contains(m.historyPartial.Content, "sensi") {
			t.Fatal("leaked a credential prefix")
		}
	}
	if got := strings.Count(m.historyPartial.Content, "[REDACTED]"); got != 3 {
		t.Fatalf("got %d redactions", got)
	}
	prev := m.historyPartial
	p.append("immediate update ")
	if m.historyPartial != prev {
		t.Fatal("batching skipped")
	}
	m.cfg.Grants.Broker = "private printed credential"
	for _, text := range []string{"private printed cr", "api_key = 'private words ", "-----BEGIN PRIVATE KEY-----\nraw key ", `{"password": "private words `, strings.Repeat("x", 32<<10) + " "} {
		p := partialText{ctx: t.Context(), m: m, task: "task_one"}
		p.append(text)
		if m.historyPartial != prev {
			t.Fatal("unsafe or oversized prefix disclosed")
		}
	}
	for _, piece := range []string{"Now Bea", "Rer\n", "private ", "printed credential and more "} {
		p.next = time.Time{}
		p.append(piece)
		if strings.Contains(m.historyPartial.Content, "private") {
			t.Fatal("disclosed a wrapped bearer")
		}
	}
}

func TestCodexStreamCancellationStopsObservation(t *testing.T) {
	t.Parallel()
	aborted := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.Copy(io.Discard, r.Body)
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, finalItem+delta)
		w.(http.Flusher).Flush()
		<-r.Context().Done()
		close(aborted)
	}))
	defer upstream.Close()
	m := &Manager{cfg: Config{InferenceURL: upstream.URL, Grants: shared.WorkerGrants{Inference: "test-inference"}}}
	origin, stop := m.codexStream(t.Context(), "task_one")
	defer stop()
	if origin == upstream.URL {
		t.Skip("no dedicated Linux loopback address")
	}
	client := &http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{}}
	defer client.CloseIdleConnections()
	req, err := http.NewRequestWithContext(t.Context(), "POST", origin+"/codex/responses", strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer test-inference")
	req.Header.Set("Thread-Id", "one")
	req.Header.Set("X-Codex-Turn-Metadata", codexTurn)
	res, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if _, err := io.ReadFull(res.Body, make([]byte, len(finalItem+delta))); err != nil || partialSnapshot(m).Content == "" {
		t.Fatalf("live output unavailable before upstream finished: %v", err)
	}
	stop()
	select {
	case <-aborted:
	case <-time.After(3 * time.Second):
		t.Fatal("upstream continued after task stopped")
	}
	if partialSnapshot(m).Content != "" {
		t.Fatal("partial left after cancellation")
	}
}
