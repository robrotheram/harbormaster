package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func TestDesignRoomKeepsCompanionDiagrams(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	const overview = "flowchart LR\n Browser --> API"
	const sequence = "sequenceDiagram\n Browser->>API: Checkout"
	const dataModel = "erDiagram\n CUSTOMER ||--o{ PURCHASE : makes"
	const revised = "sequenceDiagram\n Browser->>API: Submit payment"
	source := "%% New diagram: Checkout\n" + sequence + "\n%% New diagram: Purchase records\n" + dataModel
	var calls int
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct{ Messages []struct{ Content string } }
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || len(payload.Messages) != 2 {
			t.Error("missing inference prompt")
			http.Error(w, "invalid", 400)
			return
		}
		var input struct {
			History  []map[string]any `json:"prior_discussion"`
			Scene    string           `json:"shared_design"`
			Question string           `json:"latest_message"`
		}
		if err := json.Unmarshal([]byte(payload.Messages[1].Content), &input); err != nil {
			t.Error(err)
			http.Error(w, "invalid prompt", 400)
			return
		}
		for _, turn := range input.History {
			for _, key := range []string{"board", "diagram_id", "new_diagrams"} {
				if _, exists := turn[key]; exists {
					t.Errorf("worker conversation includes room metadata %q", key)
				}
			}
		}
		if strings.Contains(input.Question, "Submit payment") && (len(input.History) != 1 || input.History[0]["reply"] != "Updated the diagrams.") {
			t.Error("prior discussion missing from worker request")
		}
		prompt := input.Scene
		if !strings.Contains(prompt, "Browser --> API") {
			t.Error("overview missing from design context")
		}
		if strings.Contains(input.Question, "Submit payment") && (!strings.Contains(prompt, "Active diagram: Checkout") || !strings.Contains(prompt, "Purchase records")) {
			t.Error("lost the active diagram or sibling design context")
		}
		calls++
		document := source
		if calls == 1 {
			document = sequence
		} // An unmarked first attempt would replace the overview.
		answer, _ := json.Marshal(shared.DesignReply{Brief: "Checkout", Proposal: "Updated the diagrams.", Source: &document})
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, string(answer))
	}))
	defer gateway.Close()
	rt.upstream = gateway.URL
	ws := create(t, s, "multi-worker")
	if _, err := rt.StartConfigured(t.Context(), ws.ID, protocol.WorkspaceSpec{}); err != nil {
		t.Fatal(err)
	}
	const path = "/v1/projects/default/design-room"
	post := func(action string, body any, want int) []byte {
		t.Helper()
		raw, _ := json.Marshal(body)
		w := request(t, s, "POST", path+action, string(raw))
		checkStatus(t, w, want)
		return w.Body.Bytes()
	}
	ask := func(rev int, diagram, question string) {
		t.Helper()
		post("/ask", map[string]any{"revision": rev, "board_format": "mermaid", "workspace_id": ws.ID, "question": question, "diagram_id": diagram, "edit_board": true}, 200)
	}
	read := func() store.DesignRoom {
		t.Helper()
		room, err := s.Store.DesignRoom(t.Context(), "default", -1)
		if err != nil {
			t.Fatal(err)
		}
		return room
	}
	post("", map[string]any{"revision": 0, "source": overview}, 200)
	ask(1, "", "Create the new diagram that is a detail for checkout and add the purchase records view.")
	room := read()
	if calls != 2 || len(room.Diagrams) != 2 || store.MermaidSource(room.Elements) != overview || room.Diagrams[0].Source != sequence || room.Diagrams[1].Source != dataModel || len(room.Turns[0].NewDiagrams) != 2 {
		t.Fatal(room)
	}
	id := room.Diagrams[0].ID
	source = revised
	ask(2, id, "Submit payment from the browser.")
	room = read()
	if room.Turns[1].DiagramID != id || room.Diagrams[0].Source != revised || room.Diagrams[1].Source != dataModel || store.MermaidSource(room.Elements) != overview {
		t.Fatal(room)
	}
	post("", map[string]any{"revision": 2, "source": sequence, "diagram_id": id}, 409)
	post("", map[string]any{"revision": 3, "source": sequence, "diagram_id": "missing"}, 409)
	post("", map[string]any{"revision": 3, "source": sequence, "diagram_id": id}, 200)
	post("", map[string]any{"revision": 4, "new_diagram_title": "Deployment"}, 200)
	post("/notes", map[string]any{"diagram_id": id, "id": "note_one", "version": 0, "text": "Check payment", "point": map[string]any{"x": 0.5, "y": 0.5}}, 200)
	post("/notes", map[string]any{"id": "note_one", "version": 1, "remove": true}, 409)
	post("/notes", map[string]any{"diagram_id": room.Diagrams[1].ID, "id": "note_one", "version": 1, "remove": true}, 409)
	var poll struct {
		Diagrams     []store.DesignView
		Notes        []shared.BoardNote
		DiagramNotes []shared.BoardNote `json:"diagram_notes"`
	}
	w := request(t, s, "GET", path+"?after=5", "")
	if err := json.Unmarshal(w.Body.Bytes(), &poll); err != nil || len(poll.Diagrams) != 0 || len(poll.Notes) != 0 || len(poll.DiagramNotes) != 1 || poll.DiagramNotes[0].DiagramID != id {
		t.Fatal(w.Body.String())
	}
	post("/notes", map[string]any{"diagram_id": id, "id": "note_one", "version": 1, "remove": true}, 200)
	post("", map[string]any{"revision": 5, "diagram_id": id, "rename_diagram": "Payment flow"}, 200)
	post("", map[string]any{"revision": 5, "rename_diagram": "Stale overview"}, 409)
	post("", map[string]any{"revision": 6, "rename_diagram": "System map"}, 200)
	post("", map[string]any{"revision": 7, "diagram_id": "missing", "rename_diagram": "Other"}, 409)
	post("", map[string]any{"revision": 7, "rename_diagram": "   "}, 400)
	room = read()
	if room.Revision != 7 || room.OverviewTitle != "System map" || store.MermaidSource(room.Elements) != overview || room.Diagrams[0].ID != id || room.Diagrams[0].Title != "Payment flow" || room.Diagrams[0].Source != sequence {
		t.Fatal(room)
	}
	// The history now contains both a created-view receipt and a targeted edit.
	ask(7, id, "Review the payment view.")

	if w := humanRequest(t, s, "outsider@example.com", "GET", path, ""); w.Code != 404 {
		t.Fatal(w.Code)
	}
}

func TestDeleteDesignDiagram(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	const path = "/v1/projects/default/design-room"
	post := func(action, body string, want int) {
		t.Helper()
		checkStatus(t, request(t, s, "POST", path+action, body), want)
	}
	const firstNote = `{"id":"note_first","version":0,"text":"draft","point":{"x":0.5,"y":0.5}}`
	post("/notes", firstNote, 200)
	post("", `{"revision":0,"source":"flowchart LR\n A --> B"}`, 200)
	post("", `{"revision":1,"new_diagram_title":"Details"}`, 200)
	post("/report", `{"base_revision":0,"markdown":"# Shared plan"}`, 200)
	read := func() store.DesignRoom {
		t.Helper()
		room, err := s.Store.DesignRoom(t.Context(), "default", -1)
		if err != nil {
			t.Fatal(err)
		}
		return room
	}
	secondary := read().Diagrams[0].ID
	note := fmt.Sprintf(`{"id":"note_other","version":0,"diagram_id":%q,"text":"details","point":{"x":0.2,"y":0.3}}`, secondary)
	post("/notes", note, 200)
	post("/delete-diagram", `{"revision":3}`, 400)
	post("/delete-diagram", `{"revision":2,"diagram_id":"overview"}`, 409)
	if w := humanRequest(t, s, "outsider@example.com", "POST", path+"/delete-diagram", `{"revision":3,"diagram_id":"overview"}`); w.Code != 404 {
		t.Fatal(w.Code)
	}
	post("/delete-diagram", `{"revision":3,"diagram_id":"overview"}`, 200)
	room := read()
	if room.Revision != 4 || room.OverviewTitle != "" || store.MermaidSource(room.Elements) != "" || len(room.Diagrams) != 1 || room.Report != "# Shared plan" {
		t.Fatal(room)
	}
	notes, err := s.Store.DesignNotes(t.Context(), "default")
	if err != nil || len(notes) != 1 || notes[0].DiagramID != secondary {
		t.Fatal(notes, err)
	}
	post("", `{"revision":4,"source":"flowchart LR\n A --> C"}`, 409)
	post("", `{"revision":4,"rename_diagram":"Restored"}`, 409)
	post("/delete-diagram", `{"revision":4,"diagram_id":"overview"}`, 409)
	post("/notes", firstNote, 409)
	post("/delete-diagram", fmt.Sprintf(`{"revision":4,"diagram_id":%q}`, secondary), 200)
	post("/notes", note, 409)
	notes, err = s.Store.DesignNotes(t.Context(), "default")
	if err != nil || len(notes) != 0 || len(read().Diagrams) != 0 {
		t.Fatal(notes, err)
	}
	source := "flowchart LR\n Client --> Service"
	turn, err := s.Store.SaveDesignTurn(t.Context(), "default", 5, "alice", "Sketch a replacement", shared.DesignReply{Source: &source}, true)
	if err != nil {
		t.Fatal(err)
	}
	room = read()
	if room.OverviewTitle != "" || len(room.Diagrams) != 1 || room.Diagrams[0].Source != source || room.Diagrams[0].ID != turn.DiagramID || turn.DiagramID == secondary || turn.DiagramID == "" {
		t.Fatal(room, turn)
	}
}

func TestCreateDiagramWithSource(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	const path = "/v1/projects/default/design-room"
	const create = `{"revision":0,"new_diagram_title":"Queue","source":"flowchart LR\nA --> B"}`
	checkStatus(t, request(t, s, "POST", path, `{"revision":0,"new_diagram_title":"Queue","source":"bad\u0000"}`), 400)
	checkStatus(t, request(t, s, "POST", path, `{"revision":0,"new_diagram_title":"Queue","diagram_id":"existing","source":"flowchart LR"}`), 400)
	w := request(t, s, "POST", path, create)
	checkStatus(t, w, 200)
	var saved struct {
		ID string `json:"diagram_id"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &saved); err != nil || saved.ID == "" {
		t.Fatal(w.Body.String())
	}
	checkStatus(t, request(t, s, "POST", path, create), 409)
	room, err := s.Store.DesignRoom(t.Context(), "default", -1)
	if err != nil || room.Revision != 1 || len(room.Diagrams) != 1 || room.Diagrams[0] != (store.DesignView{ID: saved.ID, Title: "Queue", Source: "flowchart LR\nA --> B"}) {
		t.Fatalf("unexpected diagram: %+v, %v", room.Diagrams, err)
	}
}
