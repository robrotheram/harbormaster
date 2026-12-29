package api

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func TestDocumentDiagramsOnlyListsPublishedProjectReferences(t *testing.T) {
	t.Parallel()
	room := store.DesignRoom{Project: "demo", Diagrams: []store.DesignView{
		{ID: "flow", Title: "Checkout flow", Source: "flowchart LR\n A --> B"},
		{ID: "blank", Title: "Future", Source: " "},
	}}
	if got := documentDiagrams(room); got != "\n\nAvailable diagram references\ndemo/flow — Checkout flow" {
		t.Fatal(got)
	}
}

func TestDraftDesignDocumentUsesRoomWithoutPublishing(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	const document = "# Checkout design\n\n## Recovery\nReplay the last checkpoint."
	response := document
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		for _, want := range []string{"Keep checkpoints", "Explain recovery", "standalone technical design document", "default/overview", "harbormaster-diagram"} {
			if !strings.Contains(string(body), want) {
				t.Errorf("document prompt missing %q", want)
			}
		}
		reply, _ := json.Marshal(shared.DesignReply{Brief: "Draft only", Proposal: response})
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, string(reply))
	}))
	defer model.Close()
	rt.upstream = model.URL
	ws := create(t, s, "document-worker")
	if _, err := rt.StartConfigured(t.Context(), ws.ID, protocol.WorkspaceSpec{}); err != nil {
		t.Fatal(err)
	}
	const room = "/v1/projects/default/design-room"
	checkStatus(t, request(t, s, "POST", room+"/report", `{"base_revision":0,"markdown":"Keep checkpoints"}`), 200)
	checkStatus(t, request(t, s, "POST", room, `{"revision":1,"source":"flowchart LR\n A --> B"}`), 200)
	input := fmt.Sprintf(`{"workspace_id":%q,"revision":2,"question":"Explain recovery"}`, ws.ID)
	action := room + "/draft-document"
	if w := humanRequest(t, s, "outsider@example.com", "POST", action, input); w.Code != 404 {
		t.Fatal(w.Code)
	}
	w := request(t, s, "POST", action, input)
	var draft struct {
		Markdown string `json:"markdown"`
		Base     int    `json:"base_revision"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &draft); err != nil || w.Code != 200 || draft.Base != 1 || draft.Markdown != document {
		t.Fatal(w.Code, w.Body.String())
	}
	response = "Let's discuss this further."
	if w := request(t, s, "POST", action, input); w.Code != 502 || !strings.Contains(w.Body.String(), "INVALID_DESIGN_DOCUMENT") {
		t.Fatal(w.Code, w.Body.String())
	}
	saved, err := s.Store.DesignRoom(t.Context(), "default", -1)
	if err != nil || saved.Report != "Keep checkpoints" || saved.Revision != 2 || len(saved.Turns) != 0 {
		t.Fatal(saved, err)
	}
}
