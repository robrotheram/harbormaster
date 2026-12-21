package api

import (
	"agent-workbench/internal/designroom"
	"context"

	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"strconv"
)

// Keep element IDs, geometry, bindings and labels together when describing a
// sketch. Presentation defaults are unnecessary in the model's context.
func designContext(scene json.RawMessage, selected []string, forDrawing bool) (string, error) {
	var elements []map[string]json.RawMessage
	if err := json.Unmarshal(scene, &elements); err != nil {
		return "", err
	}
	wanted := map[string]bool{}
	for _, id := range selected {
		wanted[id] = true
	}
	for _, element := range elements {
		if len(selected) == 0 {
			break
		}
		var id string
		_ = json.Unmarshal(element["id"], &id)
		if !wanted[id] {
			continue
		}
		var container string
		if json.Unmarshal(element["containerId"], &container) == nil && container != "" {
			wanted[container] = true
		}
		for _, key := range []string{"startBinding", "endBinding"} {
			var binding struct{ ElementID string }
			if json.Unmarshal(element[key], &binding) == nil && binding.ElementID != "" {
				wanted[binding.ElementID] = true
			}
		}
	}
	visible := make([]map[string]json.RawMessage, 0)
	for _, element := range elements {
		var id, container, frame string
		_ = json.Unmarshal(element["frameId"], &frame)
		_ = json.Unmarshal(element["id"], &id)
		_ = json.Unmarshal(element["containerId"], &container)
		if string(element["type"]) == `"layer"` || string(element["isDeleted"]) == "true" || (len(wanted) > 0 && !wanted[id] && !wanted[container] && !wanted[frame]) {
			continue
		}
		brief := map[string]json.RawMessage{}
		for _, key := range strings.Fields("id type kind parentId x y width height angle text originalText containerId frameId name points startBinding endBinding boundElements strokeColor backgroundColor") {
			if v, ok := element[key]; ok {
				brief[key] = v
			}
		}
		if forDrawing {
			// Geometry and endpoints describe the design. A long pen stroke
			// can otherwise exhaust the entire prompt on one annotation.
			delete(brief, "points")
			delete(brief, "boundElements")
			if text := brief["originalText"]; len(text) > 0 && string(text) != "\"\"" {
				brief["text"] = text
			}
			delete(brief, "originalText")
			for key, value := range brief {
				if string(value) == "null" {
					delete(brief, key)
				}
			}
		}
		visible = append(visible, brief)
	}
	if len(visible) == 0 {
		return "", nil
	}
	b, err := json.Marshal(visible)
	return string(b), err
}

func (s *Server) registerDesignRoom(mux *shared.ManagementMux) {
	shared.GetProjectDesignRoomThreads.Register(mux, s.readDesignThreads)
	shared.PostProjectDesignRoomThreadState.Register(mux, s.changeDesignThreadState)
	shared.PostProjectDesignRoomThreads.Register(mux, s.createDesignThread)
	shared.PostProjectDesignRoomRenameThread.Register(mux, s.renameDesignThread)
	shared.GetProjectDesignRoomLive.Register(mux, s.designLive)
	shared.PostProjectDesignRoomNotes.Register(mux, s.saveDesignNote)
	shared.PostProjectDesignRoomDiscussion.Register(mux, s.postDesignComment)
	shared.GetProjectDesignRoomDiscussion.Register(mux, s.readDesignDiscussion)
	shared.GetProjectDesignRoom.Register(mux, s.readDesignRoom)
	shared.GetProjectDesignRoomTickets.Register(mux, s.readDesignTickets)
	shared.PostProjectDesignRoom.Register(mux, s.saveDesignRoom)
	shared.PostProjectDesignRoomApprove.Register(mux, s.approveDesignRoom)
	shared.PostProjectDesignRoomDeleteDiagram.Register(mux, s.deleteDesignDiagram)
	shared.PostProjectDesignRoomReport.Register(mux, s.saveDesignReport)
	shared.PostProjectDesignRoomDraftDocument.Register(mux, s.draftDesignDocument)
	shared.PostProjectDesignRoomSaveProposal.Register(mux, s.saveDesignProposal)
	shared.PostProjectDesignRoomTicketComment.Register(mux, s.commentDesignTicket)
	shared.PostProjectDesignRoomCreateTicket.Register(mux, s.createDesignTicket)
	shared.PostProjectDesignRoomAsk.Register(mux, s.askDesignRoom)
}

// Audit requests may read threads only through the explicit admin routes.
func (s *Server) designActor(w http.ResponseWriter, r *http.Request) (string, bool) {
	if q := r.URL.Query(); q.Has("audit") || q.Has("thread") {
		requestFailure.write(w, invalidRequest)
		return "", false
	}
	return s.projectHumanActor(w, r)
}

func (s *Server) designReader(w http.ResponseWriter, r *http.Request) (string, bool, bool) {
	actor, ok := s.projectHumanActor(w, r)
	if !ok {
		return "", false, false
	}
	q := r.URL.Query()
	if len(q["thread"]) > 1 {
		requestFailure.write(w, invalidRequest)
		return "", false, false
	}
	if !q.Has("audit") {
		return actor, false, true
	}
	if q.Get("audit") != "1" || len(q["audit"]) != 1 {
		requestFailure.write(w, invalidRequest)
		return "", false, false
	}
	return actor, true, s.projectAdmin(w, r, r.PathValue("id"))
}

func (s *Server) designThread(w http.ResponseWriter, r *http.Request, actor, id string, audit bool) (string, bool) {
	thread, err := s.Store.ResolveDesignThread(r.Context(), r.PathValue("id"), actor, id, audit)
	if errors.Is(err, store.ErrNotFound) {
		shared.Error(w, 404, "DESIGN_THREAD_NOT_FOUND")
		return "", false
	}
	if err != nil {
		storageFailure.write(w, err)
		return "", false
	}
	return thread, true
}

func (s *Server) readDesignThreads(w http.ResponseWriter, r *http.Request) {
	actor, audit, ok := s.designReader(w, r)
	if !ok {
		return
	}
	index, err := s.Store.DesignThreadIndex(r.Context(), r.PathValue("id"), actor, audit)
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	shared.JSON(w, 200, index)
}

func (s *Server) readDesignRoom(w http.ResponseWriter, r *http.Request) {
	actor, audit, ok := s.designReader(w, r)
	if !ok {
		return
	}
	after, err := strconv.Atoi(r.URL.Query().Get("after"))
	if err != nil {
		after = -1
	}
	thread, ok := s.designThread(w, r, actor, r.URL.Query().Get("thread"), audit)
	if !ok {
		return
	}
	room, err := s.Store.DesignThreadRoom(r.Context(), r.PathValue("id"), thread, after)
	if errors.Is(err, store.ErrNotFound) {
		shared.Error(w, 404, "DESIGN_THREAD_NOT_FOUND")
		return
	}
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	index, err := s.Store.DesignThreadIndex(r.Context(), room.Project, actor, audit)
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	index.ApplyMain(&room)
	notes, err := s.Store.DesignNotes(r.Context(), room.Project)
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	tickets, err := s.Store.ThreadTickets(r.Context(), room.Project, thread, room.Revision+1)
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	var diagramNotes []shared.BoardNote
	overviewNotes := notes[:0]
	for _, note := range notes {
		if note.DiagramID == "" {
			overviewNotes = append(overviewNotes, note)
		} else {
			diagramNotes = append(diagramNotes, note)
		}
	}
	var templates []designroom.Template
	if after < 0 {
		templates = designroom.Templates()
	}
	shared.JSON(w, 200, struct {
		store.DesignRoom
		Threads      []store.DesignThreadItem `json:"threads,omitempty"`
		Notes        []shared.BoardNote       `json:"notes"`
		DiagramNotes []shared.BoardNote       `json:"diagram_notes,omitempty"`
		Tickets      []store.DesignTicket     `json:"tickets,omitempty"`
		Templates    []designroom.Template    `json:"templates,omitempty"`
		Source       string                   `json:"source"`
	}{DesignRoom: room, Threads: index.Items[1:], Notes: overviewNotes, DiagramNotes: diagramNotes, Tickets: tickets, Templates: templates, Source: store.MermaidSource(room.Elements)})
}

func (s *Server) readDesignDiscussion(w http.ResponseWriter, r *http.Request) {
	actor, audit, ok := s.designReader(w, r)
	if !ok {
		return
	}
	before, err := strconv.Atoi(r.URL.Query().Get("before"))
	if err != nil || before < 1 {
		requestFailure.write(w, invalidRequest)
		return
	}
	thread, ok := s.designThread(w, r, actor, r.URL.Query().Get("thread"), audit)
	if !ok {
		return
	}
	turns, err := s.Store.ThreadDiscussion(r.Context(), r.PathValue("id"), thread, before)
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	shared.JSON(w, 200, turns)
}

func (s *Server) saveDesignRoom(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.designActor(w, r); !ok {
		return
	}
	var in designRoomUpdate
	if !decodeRouteBody(w, r, &in) {
		return
	}
	if in.Rename != nil {
		if in.Revision < 0 || !designroom.ValidViewTitle(*in.Rename) || (in.DiagramID != "" && !shared.ValidID(in.DiagramID)) || in.NewTitle != "" || in.Source != nil || in.ApplyDiagram || in.Elements != nil {
			requestFailure.write(w, invalidRequest)
			return
		}
		err := s.Store.RenameDesignView(r.Context(), r.PathValue("id"), in.Revision, in.DiagramID, strings.TrimSpace(*in.Rename))
		s.designViewResult(w, r, in.Revision, in.DiagramID, err)
		return
	}
	if in.NewTitle != "" || in.DiagramID != "" {
		invalidCreate := in.NewTitle != "" && (!designroom.ValidViewTitle(in.NewTitle) || in.DiagramID != "")
		invalidUpdate := in.DiagramID != "" && (!shared.ValidID(in.DiagramID) || in.Source == nil)
		if in.Revision < 0 || in.ApplyDiagram || in.Elements != nil || invalidCreate || invalidUpdate ||
			(in.Source != nil && !shared.ValidBoardSource(*in.Source)) {
			shared.Error(w, 400, "INVALID_DESIGN_SCENE")
			return
		}
		source := ""
		if in.Source != nil {
			source = *in.Source
		}
		s.saveNamedDiagram(w, r, in.Revision, in.DiagramID, in.NewTitle, source)
		return
	}
	if in.Source != nil {
		if in.Revision < 0 || !shared.ValidBoardSource(*in.Source) || in.ApplyDiagram || in.Elements != nil {
			shared.Error(w, 400, "INVALID_DESIGN_SCENE")
			return
		}
		ok, err := s.Store.SaveDesignRoom(r.Context(), r.PathValue("id"), in.Revision, store.SourceScene(*in.Source, in.Revision+1))
		if err != nil {
			storageFailure.write(w, err)
			return
		}
		if !ok {
			shared.Error(w, 409, "DESIGN_ROOM_CHANGED")
			return
		}
		s.designEvents.signal(r.PathValue("id"))
		shared.JSON(w, 200, map[string]int{"revision": in.Revision + 1})
		return
	}
	s.saveDesignRoomElements(in, w, r)
}

type designAction struct {
	Thread      string `json:"thread_id,omitempty"`
	DiagramID   string `json:"diagram_id,omitempty"`
	active      store.DesignView
	BoardFormat string `json:"board_format,omitempty"`
	room        store.DesignRoom
	EditBoard   bool               `json:"edit_board,omitempty"`
	Revision    int                `json:"revision"`
	Workspace   string             `json:"workspace_id"`
	Selection   *shared.AgentModel `json:"selection,omitempty"`
	Question    string             `json:"question,omitempty"`
	Selected    []string           `json:"selected,omitempty"`
}

func (s *Server) designAction(w http.ResponseWriter, r *http.Request, actor string, forDrawing bool) (designAction, string, bool) {
	var in designAction
	if !decodeRouteBody(w, r, &in) {
		return in, "", false
	}
	if (in.Workspace != "" && !shared.ValidID(in.Workspace)) || !validExplicitSelection(in.Selection) || len(in.Question) > 4096 {
		requestFailure.write(w, invalidRequest)
		return in, "", false
	}
	thread, ok := s.designThread(w, r, actor, in.Thread, false)
	if !ok {
		return in, "", false
	}
	in.Thread = thread
	room, err := s.Store.DesignThreadRoom(r.Context(), r.PathValue("id"), in.Thread, -1)
	if errors.Is(err, store.ErrNotFound) {
		shared.Error(w, 404, "DESIGN_THREAD_NOT_FOUND")
		return in, "", false
	}
	if err != nil {
		storageFailure.write(w, err)
		return in, "", false
	}
	if room.Revision != in.Revision || room.Architecture != nil {
		shared.Error(w, 409, "DESIGN_ROOM_CHANGED")
		return in, "", false
	}
	in.room = room
	active, others, exists := designroom.ViewContext(room, in.DiagramID)
	if !exists {
		shared.Error(w, 409, "DESIGN_ROOM_CHANGED")
		return in, "", false
	}
	in.active = active
	context, err := designContext(room.Elements, in.Selected, forDrawing)
	if in.DiagramID != "" || in.BoardFormat == "mermaid" || store.IsSourceScene(room.Elements) {
		context = active.Source
		if len(in.Selected) > 0 && context != "" {
			context = "Focus on these Mermaid IDs: " + strings.Join(in.Selected, ", ") + "\n" + context
		}
	}
	if room.Report != "" {
		context = "## Design plan\n\n" + room.Report + "\n\n## Whiteboard elements\n\n" + context
	}
	if room.Brief != "" {
		context = "## Design brief\n" + room.Brief + "\n\n" + context
	}
	if err != nil || len(context) > 56000 {
		shared.Error(w, 400, "DESIGN_CONTEXT_TOO_LARGE")
		return in, "", false
	}
	if len(others) > 0 {
		context = "Active diagram: " + active.Title + "\n" + context
		context += designroom.RelatedViewContext(others, min(12000, 56000-len(context)))
	}
	return in, context, true
}

func (s *Server) approveDesignRoom(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.designActor(w, r)
	if !ok {
		return
	}
	in, scene, ok := s.designAction(w, r, actor, false)
	if !ok {
		return
	}
	if in.Workspace == "" || scene == "" || in.Question != "" {
		requestFailure.write(w, invalidRequest)
		return
	}
	project := r.PathValue("id")
	if in.Selection == nil && s.cfg.RequireAgentSelection {
		workFailure.write(w, agentSelectionRequired)
		return
	}
	instruction := fmt.Sprintf("Implement the agreed design in project %s, design room revision %d. Use the labels, relationships and acceptance criteria on this board. Report the result and how you verified it.\n\n%s", project, in.Revision, scene)
	input := workItemCreate{ProjectID: project, WorkspaceID: in.Workspace, Kind: "software", Key: fmt.Sprintf("design-room-%d", in.Revision), Instruction: &instruction}
	if in.Selection != nil {
		input.Provider, input.Model, input.ReasoningEffort = in.Selection.Provider, in.Selection.Model, in.Selection.ReasoningEffort
	}
	p := principalFrom(r)
	item, _, err := s.createWorkItem(r.Context(), p, input)
	if err != nil {
		requestFailure.write(w, err)
		return
	}
	if err = s.Store.RecordDesignHandoff(r.Context(), project, in.Revision, item.ID, actor); err != nil {
		storageFailure.write(w, err)
		return
	}
	s.designEvents.signal(project)
	s.runWork(w, r, s.workRepository(), item.ID, workRunInput{ProjectID: project, Key: fmt.Sprintf("design-room-run-%d", in.Revision), Selection: in.Selection})
}

func (s *Server) prepareDesignQuestion(w http.ResponseWriter, r *http.Request, in *designAction, scene string) (shared.DesignQuestion, bool) {
	provider := ""
	if in.Selection != nil {
		provider = in.Selection.Provider
		if provider != "codex" && provider != "claude" {
			requestFailure.write(w, invalidRequest)
			return shared.DesignQuestion{}, false
		}
	}
	// Look up the association on the authorized thread, never a feature ID
	// supplied by the question. The brief and public task states are live.
	if feature := in.room.FeatureID; feature != "" {
		f, err := s.Store.Feature(r.Context(), in.room.Project, feature)
		if err != nil {
			storageFailure.write(w, err)
			return shared.DesignQuestion{}, false
		}
		viewer := principalFrom(r).human.ID
		tasks, err := s.Store.FeatureTaskStatuses(r.Context(), f, viewer)
		if err != nil {
			storageFailure.write(w, err)
			return shared.DesignQuestion{}, false
		}
		freshness := s.featureChecks.knownFreshness(f, tasks)
		scene = designroom.FeatureContext(f, tasks, viewer, freshness) + "\n" + scene
	}
	if in.Workspace == "" {
		if s.cfg.SharedWorkspaceID != "" {
			shared.Error(w, 409, "SHARED_WORKSPACE_ONLY")
			return shared.DesignQuestion{}, false
		}
		if in.Selection == nil && s.cfg.RequireAgentSelection {
			workFailure.write(w, agentSelectionRequired)
			return shared.DesignQuestion{}, false
		}
		agent, _, err := s.createWorkspace(r.Context(), principalFrom(r), workspaceCreate{Project: r.PathValue("id"), ProjectAgent: true})
		if err != nil {
			requestFailure.write(w, err)
			return shared.DesignQuestion{}, false
		}
		in.Workspace = agent.ID
	}
	unlock := s.operations.Lock(in.Workspace)
	defer unlock()
	ws, err := s.Store.Workspace(r.Context(), in.Workspace)
	if err != nil || ws.ProjectID != r.PathValue("id") || !privateChatTarget(principalFrom(r), ws) || s.cfg.SharedWorkspaceID != "" || (ws.AgentKind != "" && !shared.ValidAgentKind(ws.AgentKind)) || ws.RetainedPreview != nil {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return shared.DesignQuestion{}, false
	}
	if err = s.prepareWorkSubscription(r, ws.ID, provider); err != nil {
		workFailure.write(w, err)
		return shared.DesignQuestion{}, false
	}
	if err = s.Service.Start(r.Context(), &ws); err != nil {
		runtimeFailure.write(w, err)
		return shared.DesignQuestion{}, false
	}
	notes, err := s.Store.DesignNotes(r.Context(), ws.ProjectID)
	if err != nil {
		storageFailure.write(w, err)
		return shared.DesignQuestion{}, false
	}
	if len(notes) > 0 {
		var annotations strings.Builder
		for _, note := range notes {
			if note.DiagramID != in.DiagramID {
				continue
			}
			data, _ := json.Marshal(struct {
				Anchor string `json:"element,omitempty"`
				Text   string `json:"note"`
			}{note.Point.Anchor, note.Text})
			if annotations.Len()+len(data) > 6500 {
				break
			}
			annotations.Write(data)
			annotations.WriteByte('\n')
		}
		scene += "\n\nTeam notes pinned to the whiteboard (feedback to consider with the latest request):\n" + annotations.String()
	}
	// Workers strictly decode history. Board receipts belong to the room snapshot;
	// send only the conversation fields supported by existing worker images.
	history := make([]shared.DesignExchange, 0, len(in.room.Turns))
	for _, t := range in.room.Turns {
		message := t.Question
		if t.ReplyToTask != nil {
			message = "On the suggested task “" + t.ReplyToTask.Title + "”: " + message
		}
		history = append(history, shared.DesignExchange{
			Revision: t.Revision, BaseRevision: t.BaseRevision, Author: t.Author,
			Question: message, Reply: t.Reply, FollowUp: t.FollowUp,
		})
	}
	if in.Thread != "" {
		scene = "Use this thread’s conversation history and brief for prior decisions. The shared project documents and whiteboard are references for this idea.\n\n" + scene
	}
	return shared.DesignQuestion{Question: in.Question, Scene: scene, History: history, Selection: in.Selection}, true
}

func (s *Server) askDesignRoom(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.designActor(w, r)
	if !ok {
		return
	}
	in, scene, ok := s.designAction(w, r, actor, true)
	if !ok {
		return
	}
	if strings.TrimSpace(in.Question) == "" {
		requestFailure.write(w, invalidRequest)
		return
	}
	question, ok := s.prepareDesignQuestion(w, r, &in, scene)
	if !ok {
		return
	}
	scene = question.Scene
	mermaid := in.DiagramID != "" || in.BoardFormat == "mermaid" || store.IsSourceScene(in.room.Elements)
	target := designroom.RequestedFormat(in.Question)
	discussion := in.room.FeatureID != "" && !in.EditBoard
	if discussion {
		scene = "This is a private feature discussion. Leave the shared whiteboard unchanged. Return null for diagram and source.\n\n" + scene
	} else if mermaid {
		intent := "Discuss the design. Only change the diagram if the user's message calls for it."
		if in.EditBoard {
			intent = "Update the diagram to implement the latest request."
		}
		guidance := designroom.MermaidBoardGuidance
		guidance += " For a request for additional or separate views, leave the active diagram intact and put each new diagram in source, starting each section with a line '%% New diagram: ' followed by its short descriptive title, then its complete Mermaid document. Repeat for each requested view. An unmarked first document edits the active diagram. For a blank active diagram, use it for the first requested view. For revisions or format conversions, return only the unmarked revised document. Other diagrams supplied as references are context only."
		if hint := designroom.FormatGuidance(target, in.active.Source); hint != "" {
			guidance += "\n" + hint
		} else if target == "classDiagram" && designroom.MentionsC4(in.Question) {
			guidance += "\n" + designroom.C4BoardGuidance
		}
		scene = "Shared board format: Mermaid. " + intent + "\n" + guidance + "\n\n" + scene
	} else if in.EditBoard {
		scene = "Whiteboard edit requested. Return a diagram patch that visibly implements the latest request.\n\n" + scene
	}
	question.Scene = scene
	ctx, cancel := context.WithTimeout(r.Context(), shared.DesignAnswerTimeout)
	defer cancel()
	reply, err := s.designReply(ctx, in.Workspace, question)
	if discussion {
		// A model response cannot publish private discussion to the board.
		reply.Source, reply.Diagram = nil, nil
	} else if mermaid {
		correction := ""
		if err == nil {
			correction = designroom.ViewCorrection(reply, target, in.EditBoard, in.active.Source, in.Question)
		} else if errors.Is(err, errDesignReply) && in.EditBoard && target != "" {
			correction = "The worker could not read the previous answer. Return one complete JSON response using the board format instructions."
		}
		if correction != "" {
			// Repair once within the original deadline, before committing anything.
			question.Scene += "\n\nCorrection to the previous attempt: " + correction
			reply, err = s.designReply(ctx, in.Workspace, question)
			if err == nil && designroom.ViewCorrection(reply, target, in.EditBoard, in.active.Source, in.Question) != "" {
				err = errDesignReply
			}
		}
	}
	if errors.Is(err, errDesignReply) {
		shared.Error(w, 502, "INVALID_DESIGN_REPLY")
		return
	}
	if err != nil {
		shared.WriteHTTPError(w, err, designUnavailable)
		return
	}
	if reply.Diagram != nil && !prepareBoardEdit(reply.Diagram, in.room.Elements) {
		shared.Error(w, 502, "INVALID_DESIGN_REPLY")
		return
	}
	s.saveDesignAnswer(w, r, in, actor, reply)
}

// Guard model edits against changes made after the question was sent. Arrow
// endpoints must exist either on the board or among the proposed additions.
func prepareBoardEdit(edit *shared.DesignDiagram, scene json.RawMessage) bool {
	var elements []struct {
		ID, ContainerID, Type string
		Version               int
		IsDeleted             bool
	}
	if json.Unmarshal(scene, &elements) != nil {
		return false
	}
	refs := map[string]bool{}
	versions := map[string]int{}
	deleted := map[string]bool{}
	for _, e := range elements {
		if e.IsDeleted {
			deleted[e.ID] = true
			continue
		}
		if e.Type == "rectangle" || e.Type == "ellipse" || e.Type == "diamond" || e.Type == "text" {
			refs[e.ID] = true
		}
	}
	// Deleted elements are absent from the model's view. Give new objects a
	// fresh identity if the model reuses a name still held by a tombstone.
	replacements := map[string]string{}
	for i := range edit.Nodes {
		n := &edit.Nodes[i]
		if deleted[n.ID] {
			id := shared.NewID("shape_")
			replacements[n.ID] = id
			n.ID = id
		}
		refs[n.ID] = true
		versions[n.ID] = 0
	}
	for _, id := range edit.Remove {
		delete(refs, id)
		versions[id] = 0
	}
	for i := range edit.Flows {
		f := &edit.Flows[i]
		if id := replacements[f.From]; id != "" {
			f.From = id
		}
		if id := replacements[f.To]; id != "" {
			f.To = id
		}
		if deleted[f.ID] {
			f.ID = shared.NewID("arrow_")
		}
		if !refs[f.From] || !refs[f.To] {
			return false
		}
		if f.ID != "" {
			versions[f.ID] = 0
		}
		versions[f.From], versions[f.To] = 0, 0
	}
	for _, e := range elements {
		_, target := versions[e.ID]
		_, label := versions[e.ContainerID]
		if target || label {
			versions[e.ID] = e.Version
		}
	}
	edit.BoardVersions = versions
	return true
}

func (s *Server) saveDesignReport(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.designActor(w, r); !ok {
		return
	}
	var in struct {
		Base     *int    `json:"base_revision"`
		Markdown *string `json:"markdown"`
	}
	if !decodeRouteBody(w, r, &in) {
		return
	}
	if in.Base == nil || *in.Base < 0 || in.Markdown == nil || len(*in.Markdown) > 24000 {
		shared.Error(w, 400, "INVALID_PLAN_REPORT")
		return
	}
	rev, err := s.Store.SaveDesignReport(r.Context(), r.PathValue("id"), *in.Base, *in.Markdown)
	if errors.Is(err, store.ErrNotFound) {
		shared.Error(w, 409, "PLAN_REPORT_CHANGED")
		return
	}
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	s.designEvents.signal(r.PathValue("id"))
	shared.JSON(w, 200, map[string]int{"revision": rev, "report_revision": *in.Base + 1})
}

func (s *Server) postDesignComment(w http.ResponseWriter, r *http.Request) {
	author, ok := s.designActor(w, r)
	if !ok {
		return
	}
	var in struct {
		Message string `json:"message"`
		Thread  string `json:"thread_id,omitempty"`
	}
	if !decodeRouteBody(w, r, &in) {
		return
	}
	message := strings.TrimSpace(in.Message)
	if message == "" || len(message) > 16000 {
		requestFailure.write(w, invalidRequest)
		return
	}
	thread, ok := s.designThread(w, r, author, in.Thread, false)
	if !ok {
		return
	}
	turn, err := s.Store.PostDesignComment(r.Context(), r.PathValue("id"), author, message, thread)
	if errors.Is(err, store.ErrNotFound) {
		shared.Error(w, 404, "DESIGN_THREAD_NOT_FOUND")
		return
	}
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	s.designEvents.signal(r.PathValue("id"))
	shared.JSON(w, 200, turn)
}

func (s *Server) createDesignThread(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.designActor(w, r)
	if !ok {
		return
	}
	var t store.DesignThread
	if !decodeRouteBody(w, r, &t) {
		return
	}
	t.Title = strings.TrimSpace(t.Title)
	if t.Archived || !shared.ValidID(t.ID) || (t.Title != "" && !designroom.ValidViewTitle(t.Title)) ||
		t.Fork < 0 || (t.Parent != "" && (!shared.ValidID(t.Parent) || t.Fork == 0 || t.Parent == t.ID)) ||
		(t.FeatureID != "" && (!shared.ValidID(t.FeatureID) || t.Parent != "" || t.Fork != 0 || t.Title != "")) {
		requestFailure.write(w, invalidRequest)
		return
	}
	t, err := s.Store.CreateOwnedDesignThread(r.Context(), r.PathValue("id"), actor, t)
	if errors.Is(err, store.ErrNotFound) {
		shared.Error(w, 409, "DESIGN_THREAD_CONFLICT")
		return
	}
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	s.designEvents.signal(r.PathValue("id"))
	shared.JSON(w, 200, t)
}

func (s *Server) renameDesignThread(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.designActor(w, r)
	if !ok {
		return
	}
	var in struct {
		ID       string `json:"id"`
		Previous string `json:"previous_title"`
		Title    string `json:"title"`
	}
	if !decodeRouteBody(w, r, &in) {
		return
	}
	in.Title = strings.TrimSpace(in.Title)
	if !shared.ValidID(in.ID) || !designroom.ValidViewTitle(in.Title) || !designroom.ValidViewTitle(in.Previous) {
		requestFailure.write(w, invalidRequest)
		return
	}
	thread, ok := s.designThread(w, r, actor, in.ID, false)
	if !ok {
		return
	}
	err := s.Store.RenameDesignThread(r.Context(), r.PathValue("id"), thread, in.Previous, in.Title)
	if errors.Is(err, store.ErrNotFound) {
		shared.Error(w, 409, "DESIGN_THREAD_CONFLICT")
		return
	}
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	s.designEvents.signal(r.PathValue("id"))
	shared.JSON(w, 200, in.Title)
}

func (s *Server) changeDesignThreadState(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.designActor(w, r)
	if !ok {
		return
	}
	var in struct {
		ID       *string `json:"id"`
		State    string  `json:"state"`
		Revision *int    `json:"revision"`
	}
	if !decodeRouteBody(w, r, &in) {
		return
	}
	if in.ID == nil || (*in.ID != "" && !shared.ValidID(*in.ID)) || in.Revision == nil || *in.Revision < 0 ||
		(in.State != "archived" && in.State != "active" && in.State != "deleted") {
		requestFailure.write(w, invalidRequest)
		return
	}
	project := r.PathValue("id")
	err := s.Store.ChangeOwnedDesignThreadState(r.Context(), project, actor, *in.ID, in.State, *in.Revision)
	if errors.Is(err, store.ErrNotFound) {
		shared.Error(w, 409, "DESIGN_THREAD_CONFLICT")
		return
	}
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	s.designEvents.signal(project)
	shared.JSON(w, 200, map[string]int{"revision": *in.Revision + 1})
}

type designRoomUpdate struct {
	DiagramID    string          `json:"diagram_id,omitempty"`
	Rename       *string         `json:"rename_diagram,omitempty"`
	NewTitle     string          `json:"new_diagram_title,omitempty"`
	Revision     int             `json:"revision"`
	Elements     json.RawMessage `json:"elements"`
	Source       *string         `json:"source"`
	ApplyDiagram bool            `json:"apply_diagram"`
}

func (s *Server) saveDesignRoomElements(in designRoomUpdate, w http.ResponseWriter, r *http.Request) {
	var elements []struct {
		ID, Type            string
		Version             int
		X, Y, Width, Height *float64
	}
	if in.Revision < 0 || (!(in.ApplyDiagram && in.Elements == nil) && (json.Unmarshal(in.Elements, &elements) != nil || elements == nil || len(elements) > 4000)) {
		shared.Error(w, 400, "INVALID_DESIGN_SCENE")
		return
	}
	seen := map[string]bool{}
	for _, e := range elements {
		switch e.Type {
		case "layer", "text", "rectangle", "diamond", "ellipse", "line", "arrow", "freedraw", "frame":
		default:
			shared.Error(w, 400, "INVALID_DESIGN_SCENE")
			return
		}
		if e.ID == "" || seen[e.ID] || e.Version < 1 || e.X == nil || e.Y == nil || e.Width == nil || e.Height == nil {
			shared.Error(w, 400, "INVALID_DESIGN_SCENE")
			return
		}
		seen[e.ID] = true
	}
	if in.ApplyDiagram {
		next, err := s.Store.ApplyDesignDiagram(r.Context(), r.PathValue("id"), in.Revision, in.Elements)
		if errors.Is(err, store.ErrNotFound) {
			shared.Error(w, 409, "DESIGN_ROOM_CHANGED")
			return
		}
		if err != nil {
			storageFailure.write(w, err)
			return
		}
		s.designEvents.signal(r.PathValue("id"))
		shared.JSON(w, 200, map[string]int{"revision": next})
		return
	}
	changed, err := s.Store.SaveDesignRoom(r.Context(), r.PathValue("id"), in.Revision, in.Elements)
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	if !changed {
		shared.Error(w, 409, "DESIGN_ROOM_CHANGED")
		return
	}
	s.designEvents.signal(r.PathValue("id"))
	shared.JSON(w, 200, map[string]int{"revision": in.Revision + 1})
}

func (s *Server) saveDesignAnswer(w http.ResponseWriter, r *http.Request, in designAction, actor string, reply shared.DesignReply) {
	var views []store.DesignView
	if reply.Source != nil {
		var valid bool
		views, valid = designroom.SplitViews(*reply.Source)
		if !valid {
			shared.Error(w, 502, "INVALID_DESIGN_REPLY")
			return
		}
	}
	turn, err := s.Store.SaveDesignViewTurn(r.Context(), in.room.Project, in.Revision, actor, strings.TrimSpace(in.Question), reply, in.EditBoard, in.DiagramID, views, in.Thread)
	if errors.Is(err, store.ErrNotFound) {
		shared.Error(w, 409, "DESIGN_ROOM_CHANGED")
		return
	}
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	s.designEvents.signal(r.PathValue("id"))
	shared.JSON(w, 200, map[string]any{"revision": turn.Revision, "diagram_id": turn.DiagramID, "diagram_updated": reply.Diagram != nil || reply.Source != nil, "proposal": reply.Proposal})
}
