package workspace

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"agent-workbench/internal/shared"
)

// The pinned codex exec --json emits only completed agent messages. Observe
// its existing Responses stream inside the worker, without changing the
// subscription gateway or giving the observer any additional authority.
func (m *Manager) codexStream(ctx context.Context, task string) (string, func()) {
	fallback := func() {}
	target, err := url.Parse(m.cfg.InferenceURL)
	if err != nil || target.Host == "" || (target.Scheme != "http" && target.Scheme != "https") || target.User != nil || target.RawQuery != "" || target.Fragment != "" || m.cfg.Grants.Inference == "" || !shared.ValidID(task) {
		return m.cfg.InferenceURL, fallback
	}
	// Dedicated Linux loopback address outside the preview listener set.
	// A worker without this address still runs with normal CLI progress.
	ln, err := net.Listen("tcp4", "127.0.0.2:0")
	if err != nil {
		return m.cfg.InferenceURL, fallback
	}
	prefix := "/" + rand.Text()
	host := ln.Addr().String()
	gateway := strings.TrimRight(m.cfg.InferenceURL, "/")
	client := &http.Client{Transport: &http.Transport{IdleConnTimeout: time.Minute}, Timeout: 10 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	ctx, cancel := context.WithCancel(ctx)
	srv := &http.Server{
		BaseContext:       func(net.Listener) context.Context { return ctx },
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 30 * time.Second, IdleTimeout: time.Minute, MaxHeaderBytes: 64 << 10,
		ErrorLog: log.New(io.Discard, "", 0),
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			path, ok := strings.CutPrefix(r.URL.EscapedPath(), prefix)
			if !ok || (path != "/codex/responses" && path != "/codex/responses/compact") || r.Method != http.MethodPost || r.Host != host || r.URL.RawQuery != "" || r.URL.IsAbs() ||
				len(r.Header.Values("Authorization")) != 1 || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+m.cfg.Grants.Inference)) != 1 {
				http.NotFound(w, r)
				return
			}
			req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, gateway+path, http.MaxBytesReader(w, r.Body, 4<<20))
			if err != nil {
				w.WriteHeader(http.StatusBadGateway)
				return
			}
			// Forward only the CLI's own grant and gateway-supported metadata.
			req.ContentLength = r.ContentLength
			for _, name := range []string{"Authorization", "Content-Type", "Content-Encoding", "Accept", "Originator", "Version", "Session_id", "OpenAI-Beta", "X-Codex-Turn-Metadata"} {
				if value := r.Header.Get(name); value != "" {
					req.Header.Set(name, value)
				}
			}
			res, err := client.Do(req)
			if err != nil {
				w.WriteHeader(http.StatusBadGateway)
				return
			}
			defer res.Body.Close()
			typ := res.Header.Get("Content-Type")
			w.Header().Set("Content-Type", typ)
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(res.StatusCode)
			var out io.Writer = flushStream{w}
			if path == "/codex/responses" && res.StatusCode == http.StatusOK && strings.TrimSpace(strings.SplitN(typ, ";", 2)[0]) == "text/event-stream" && rootCodexTurn(r) {
				out = io.MultiWriter(&codexText{m: m, task: task, ctx: r.Context()}, out)
			}
			if _, err := io.Copy(out, res.Body); err != nil {
				panic(http.ErrAbortHandler)
			}
		}),
	}
	go srv.Serve(ln)
	return "http://" + host + prefix, func() {
		cancel()
		srv.Close()
		client.CloseIdleConnections()
		m.clearPartial(task)
	}
}

type flushStream struct{ http.ResponseWriter }

func (w flushStream) Write(p []byte) (int, error) {
	n, err := w.ResponseWriter.Write(p)
	if err == nil {
		err = http.NewResponseController(w.ResponseWriter).Flush()
	}
	return n, err
}

func rootCodexTurn(r *http.Request) bool {
	var meta struct {
		Agent   string `json:"agent_name"`
		Kind    string `json:"request_kind"`
		Source  string `json:"thread_source"`
		Trigger string `json:"turn_trigger"`
		Thread  string `json:"thread_id"`
	}
	return json.Unmarshal([]byte(r.Header.Get("X-Codex-Turn-Metadata")), &meta) == nil && meta.Agent == "/root" && meta.Kind == "turn" && meta.Source == "user" && meta.Trigger == "exec" && meta.Thread != "" && meta.Thread == r.Header.Get("Thread-Id")
}

// Never interpret raw output as text. Only deltas for the current explicitly
// public final-answer item can enter the transient slot. Malformed/oversized
// provider lines disable previews for the response without affecting the CLI.
type codexText struct {
	m        *Manager
	task     string
	ctx      context.Context
	buf      []byte
	disabled bool
	id       string
	preview  partialText
}

func (c *codexText) Write(p []byte) (int, error) {
	n := len(p)
	for len(p) > 0 && !c.disabled {
		line, rest, complete := bytes.Cut(p, []byte{'\n'})
		if len(c.buf)+len(line) > 128<<10 {
			c.disabled = true
			break
		}
		c.buf = append(c.buf, line...)
		if !complete {
			break
		}
		if raw, ok := bytes.CutPrefix(c.buf, []byte("data:")); ok {
			c.consume(raw)
		}
		c.buf = c.buf[:0]
		p = rest
	}
	return n, nil
}
func (c *codexText) consume(raw []byte) {
	var event struct {
		Type   string
		ItemID string `json:"item_id"`
		Delta  json.RawMessage
		Item   struct{ Type, ID, Phase, Role string }
	}
	if json.Unmarshal(raw, &event) != nil {
		c.disabled = true
		return
	}
	switch event.Type {
	case "response.output_item.added":
		c.id = ""
		v := event.Item
		if v.Type == "message" && v.Role == "assistant" && v.Phase == "final_answer" && shared.ValidID(v.ID) {
			c.id = v.ID
			c.preview = partialText{m: c.m, task: c.task, ctx: c.ctx}
		}
	case "response.output_text.delta":
		var delta string
		if c.id != "" && c.id == event.ItemID && json.Unmarshal(event.Delta, &delta) == nil {
			c.preview.append(delta)
		}
	case "response.output_item.done", "response.completed", "response.failed", "response.incomplete":
		c.id = ""
	}
}
