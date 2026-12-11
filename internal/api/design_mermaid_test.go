package api

import (
	"agent-workbench/internal/designroom"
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

func TestDiagramFormatRequests(t *testing.T) {
	t.Parallel()
	for question, want := range map[string]string{
		"Use an ERD with a sequence number for each record":           "erDiagram",
		"Show the state of the service":                               "",
		"Add a block to the current diagram":                          "",
		"Replace this flowchart with an entity relationship diagram":  "erDiagram",
		"Draw a block diagram":                                        "block",
		"Give me an entity relationship diagram":                      "erDiagram",
		"Draw the enterity releations":                                "erDiagram",
		"Use event modelling":                                         "eventmodeling",
		"Can we get a packet layout?":                                 "packet",
		"Show a requirementDiagram":                                   "requirementDiagram",
		"Create a stateDiagram-v2 for orders":                         "stateDiagram-v2",
		"Make a timeline":                                             "timeline",
		"Convert the flowchart into agentflow":                        "agentflow-beta",
		"Use architecture-beta":                                       "architecture-beta",
		"Sketch a railroad diagram":                                   "railroad-beta",
		"Convert to EBNF railroad":                                    "railroad-ebnf-beta",
		"Draw a swim lane":                                            "swimlane-beta",
		"Use a swimlane instead of a flowchart":                       "swimlane-beta",
		"Convert the block diagram into a mindmap":                    "",
		"I have a C4 container view. Show me a C4 component diagram.": "C4Component",
		"I have a c4 version":                                         "C4",
		"Draw a C4 system context diagram":                            "C4Context",
		"Convert this flowchart to C4Container":                       "C4Container",
		"Show me a C4 component diagram":                              "C4Component",
		"C4 L3 of the API":                                            "C4Component",
		"C4 level 4 of the handler":                                   "classDiagram",
		"Convert this from C4 to a flowchart":                         "flowchart",
		"Use C4 as a sequence diagram instead":                        "sequenceDiagram",
		"Don't use C4 for this":                                       "",
		"How does C4 work?":                                           "",
	} {
		if got := designroom.RequestedFormat(question); got != want {
			t.Errorf("%q: got %q, want %q", question, got, want)
		}
	}
	context := "---\ntitle: System\n---\n%% source note\nC4Context\nSystem(app, \"App\")"
	for _, target := range []string{"C4", "C4Context"} {
		if !designroom.MatchesMermaidView(context, target) {
			t.Fatal(target)
		}
	}
	if designroom.MatchesMermaidView(context, "C4Component") || designroom.MatchesMermaidView("C4Component\nflowchart LR\nA --> B", "C4") {
		t.Fatal("an unrelated level or an empty C4 heading passed validation")
	}
}

func TestSharedDiagramTemplatesMatchWorkerFormats(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	const path = "/v1/projects/default/design-room"
	var room struct{ Templates []designroom.Template }
	if err := json.Unmarshal(request(t, s, "GET", path, "").Body.Bytes(), &room); err != nil {
		t.Fatal(err)
	}
	wanted := strings.Fields("block C4 erDiagram eventmodeling flowchart packet requirementDiagram sequenceDiagram stateDiagram-v2 timeline agentflow-beta architecture-beta railroad-beta swimlane-beta xychart-beta")
	for _, target := range wanted {
		found := false
		for _, tmpl := range room.Templates {
			if tmpl.ID != target {
				continue
			}
			found = true
			if !designroom.MatchesMermaidView(tmpl.Source, target) || designroom.FormatGuidance(target, "") == "" {
				t.Errorf("template or assistant guidance missing for %s", target)
			}
			other := "flowchart LR\nA --> B"
			if target == "flowchart" {
				other = "sequenceDiagram\nA->>B: Review"
			}
			if designroom.MermaidCorrection(shared.DesignReply{Source: &other}, target, true) == "" {
				t.Errorf("accepted incorrect notation for %s", target)
			}
		}
		if !found {
			t.Errorf("missing template %s", target)
		}
	}
	if strings.Contains(request(t, s, "GET", path+"?after=0", "").Body.String(), `"templates"`) {
		t.Error("incremental read resent templates")
	}
	if !designroom.MatchesMermaidView("---\ntitle: Example\n---\n%% comment\ngraph LR; A --> B", "flowchart") {
		t.Error("flowchart alias with metadata was rejected")
	}
	bad := "requirementDiagram\nelement check {\n  type: test\n}"
	if designroom.MermaidCorrection(shared.DesignReply{Source: &bad}, "requirementDiagram", true) == "" {
		t.Error("unquoted reserved element type accepted")
	}
	quoted := strings.Replace(bad, "type: test", `type: "test"`, 1)
	if designroom.MermaidCorrection(shared.DesignReply{Source: &quoted}, "requirementDiagram", true) != "" {
		t.Error("valid quoted type rejected")
	}
}

func TestC4ConversionRepairsWorkerReplyBeforePublishing(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	var calls int
	answer := shared.DesignReply{Proposal: "Here is a C4-style view.", Brief: "Review service"}
	patch := &shared.DesignDiagram{Title: "C4-style view", Nodes: []shared.DesignNode{{ID: "app", Label: "Review", Kind: "service"}}}
	component := "C4Component\nContainer_Boundary(api, \"Review API\") {\nComponent(handler, \"Handler\", \"HTTP\")\n}"
	flow := "flowchart LR\n  A --> B"
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct{ Messages []struct{ Content string } }
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || len(payload.Messages) != 2 {
			t.Error("bad inference request")
			http.Error(w, "bad request", 400)
			return
		}
		prompt := payload.Messages[1].Content
		if !strings.Contains(prompt, "Container_Boundary") || !strings.Contains(prompt, "requested native") {
			t.Error("missing native C4 guidance")
		}
		calls++
		answer.Source, answer.Diagram = nil, nil
		switch calls {
		case 1: // A pre-Mermaid worker returns the same shape patch seen in the reported room.
			answer.Diagram = patch
		case 2:
			if !strings.Contains(prompt, "Correction to the previous attempt") {
				t.Error("missing correction")
			}
			answer.Proposal = "Component view.\n\n```mermaid\n" + component + "\n```"
		default:
			answer.Source = &flow
			answer.Proposal = "Revised the C4 view."
		}
		data, _ := json.Marshal(answer)
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, string(data))
	}))
	defer gateway.Close()
	rt.upstream = gateway.URL
	ws := create(t, s, "c4-worker")
	if _, err := rt.StartConfigured(t.Context(), ws.ID, protocol.WorkspaceSpec{}); err != nil {
		t.Fatal(err)
	}
	const path = "/v1/projects/default/design-room"
	if w := request(t, s, "POST", path, `{"revision":0,"elements":[{"id":"app","type":"rectangle","text":"Review","version":1,"x":0,"y":0,"width":80,"height":40}]}`); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	ask := func(rev int) int {
		body := fmt.Sprintf(`{"workspace_id":%q,"board_format":"mermaid","edit_board":true,"revision":%d,"question":"Show me a C4 component diagram"}`, ws.ID, rev)
		return request(t, s, "POST", path+"/ask", body).Code
	}
	if status := ask(1); status != 200 || calls != 2 {
		t.Fatal(status, calls)
	}
	if status := ask(2); status != 502 || calls != 4 {
		t.Fatal(status, calls)
	}
	room, err := s.Store.DesignRoom(t.Context(), "default", -1)
	if err != nil || room.Revision != 2 || len(room.Turns) != 1 || store.MermaidSource(room.Elements) != component {
		t.Fatal(room, err)
	}
}

func TestAssistantChoosesFirstDiagramFromDesignQuestion(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	const question = "How do customers, orders and line items relate?"
	const source = "erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  ORDER ||--|{ LINE_ITEM : contains"
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct{ Messages []struct{ Content string } }
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || len(payload.Messages) != 2 {
			t.Error("invalid inference request")
			http.Error(w, "invalid request", 400)
			return
		}
		if !strings.Contains(payload.Messages[1].Content, question) || !strings.Contains(payload.Messages[1].Content, "When no format is requested, choose the view") {
			t.Error("missing design question or format selection guidance")
		}
		answer, _ := json.Marshal(map[string]string{"proposal": "Each customer can place multiple orders.", "brief": "Model orders and their line items.", "source": source})
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, string(answer))
	}))
	defer gateway.Close()
	rt.upstream = gateway.URL
	ws := create(t, s, "diagram-worker")
	if _, err := rt.StartConfigured(t.Context(), ws.ID, protocol.WorkspaceSpec{}); err != nil {
		t.Fatal(err)
	}
	body := fmt.Sprintf(`{"workspace_id":%q,"board_format":"mermaid","edit_board":true,"revision":0,"question":%q}`, ws.ID, question)
	w := request(t, s, "POST", "/v1/projects/default/design-room/ask", body)
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	room, err := s.Store.DesignRoom(t.Context(), "default", -1)
	if err != nil || store.MermaidSource(room.Elements) != source {
		t.Fatal("assistant's diagram was not published", room, err)
	}
}
