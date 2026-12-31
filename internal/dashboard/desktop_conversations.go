package dashboard

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"agent-workbench/internal/shared"
)

type desktopMutationKey struct{}

func desktopPostHeaders(r *http.Request, origin, contentType string) bool {
	return len(r.Header.Values("Origin")) == 1 && r.Header.Get("Origin") == origin &&
		len(r.Header.Values("Content-Type")) == 1 && r.Header.Get("Content-Type") == contentType &&
		len(r.Header.Values("X-Workbench-Request")) == 1 && r.Header.Get("X-Workbench-Request") == "1"
}

// Keep this separate from desktopRead, which also selects the cacheable reader format.
// The control plane still checks membership, ownership and the current attempt.
func desktopConversation(r *http.Request, origin string, management bool) bool {
	if r.URL.EscapedPath() != r.URL.Path || r.URL.ForceQuery || !strings.HasPrefix(r.URL.Path, "/ui-api/") {
		return false
	}
	p := strings.Split(strings.TrimPrefix(r.URL.Path, "/ui-api/"), "/")
	if len(p) > 1 && !shared.ValidID(p[1]) {
		return false
	}
	if r.Method == http.MethodPost {
		if r.URL.RawQuery != "" || !desktopPostHeaders(r, origin, "application/json") {
			return false
		}
		switch {
		case len(p) == 1 && p[0] == "work-items":
			// Plain conversation grants only create software drafts.
			var draft struct {
				First   *shared.FirstPrompt `json:"first_prompt,omitempty"`
				Project string              `json:"project_id"`
				Worker  string              `json:"workspace_id"`
				Empty   bool                `json:"empty_thread"`
				Kind    string              `json:"kind"`
				Key     string              `json:"idempotency_key"`
			}
			if !desktopBody(r, &draft) || !draft.Empty || !shared.ValidID(draft.Project) || !shared.ValidKey(draft.Key) || (draft.Worker != "" && !shared.ValidID(draft.Worker)) {
				return false
			}
			if draft.Kind == "software" {
				return draft.First == nil || draft.First.Valid()
			}
			return management && draft.First == nil && shared.ValidWorkspaceProfile(draft.Kind)
		case len(p) == 3 && p[0] == "work-items" && p[2] == "archive":
			var change struct {
				Project  string `json:"project_id"`
				Archived *bool  `json:"archived"`
			}
			return desktopBody(r, &change) && shared.ValidID(change.Project) && change.Archived != nil
		case len(p) == 3 && p[0] == "work-items" && p[2] == "continue":
			var prompt struct {
				Attachments  []shared.PromptFile       `json:"attachments,omitempty"`
				Screenshots  []shared.ReviewScreenshot `json:"screenshots,omitempty"`
				Project      string                    `json:"project_id"`
				Instruction  string                    `json:"instruction"`
				Expected     string                    `json:"expected_attempt_id"`
				Key          string                    `json:"idempotency_key"`
				Selection    *shared.AgentModel        `json:"selection,omitempty"`
				Presentation string                    `json:"presentation,omitempty"`
			}
			return desktopBody(r, &prompt) && shared.ValidID(prompt.Project) && shared.ValidKey(prompt.Key) && strings.TrimSpace(prompt.Instruction) != "" && len(prompt.Instruction) <= 16000
		case len(p) == 3 && p[0] == "workspaces" && p[2] == "start":
			var start struct {
				Key string `json:"idempotency_key"`
			}
			return desktopBody(r, &start) && shared.ValidKey(start.Key)
		}
		return false
	}
	if r.Method != http.MethodGet || r.ContentLength != 0 {
		return false
	}
	if len(p) == 3 && p[0] == "workspaces" && p[2] == "models" {
		return r.URL.RawQuery == ""
	}
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || !shared.ValidID(q.Get("project_id")) {
		return false
	}
	for _, v := range q {
		if len(v) != 1 {
			return false
		}
	}
	q.Del("project_id")
	if len(p) == 1 && p[0] == "workspaces" {
		return len(q) == 0
	}
	if p[0] != "work-items" {
		return false
	}
	switch len(p) {
	case 1:
		return len(q) == 0 || len(q) == 1 && shared.ValidID(q.Get("after")) && strings.HasPrefix(q.Get("after"), "work_")
	case 3:
		return p[2] == "attempts" && len(q) == 0 || p[2] == "instruction" && len(q) == 1 && q.Get("revision") == "first"
	case 5, 6:
		if p[2] != "attempts" || !shared.ValidID(p[3]) || p[4] != "history" || len(p) == 6 && p[5] != "events" {
			return false
		}
		after, err := strconv.ParseUint(q.Get("after"), 10, 63)
		return len(q) == 1 && err == nil && strconv.FormatUint(after, 10) == q.Get("after")
	}
	return false
}

// Re-encode the narrow wire type so no other fields can reach the upstream API.
func desktopBody(r *http.Request, v any) bool {
	size := shared.DashboardBodyLimit(r.Method, strings.TrimPrefix(r.URL.Path, "/ui-api"))
	if !strings.HasSuffix(r.URL.Path, "/continue") {
		size = min(size, 128<<10)
	}
	limit := &io.LimitedReader{R: r.Body, N: size + 1}
	dec := json.NewDecoder(limit)
	dec.DisallowUnknownFields()
	if dec.Decode(v) != nil || dec.Decode(new(any)) != io.EOF || limit.N == 0 {
		return false
	}
	b, err := json.Marshal(v)
	if err != nil || int64(len(b)) > size {
		return false
	}
	r.Body.Close()
	r.Body = io.NopCloser(bytes.NewReader(b))
	r.ContentLength = int64(len(b))
	return true
}
