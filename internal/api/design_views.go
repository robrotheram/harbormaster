package api

import (
	"database/sql"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func validViewTitle(title string) bool {
	return strings.TrimSpace(title) != "" && len(title) <= 160 && strings.IndexFunc(title, unicode.IsControl) < 0
}

func (s *Server) saveNamedDiagram(w http.ResponseWriter, r *http.Request, revision int, id, title, source string) {
	id, err := s.Store.SaveDesignView(r.Context(), r.PathValue("id"), revision, id, strings.TrimSpace(title), source)
	s.designViewResult(w, r, revision, id, err)
}

func (s *Server) deleteDesignDiagram(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.projectHumanActor(w, r); !ok {
		return
	}
	var in struct {
		Revision *int   `json:"revision"`
		ID       string `json:"diagram_id"`
	}
	if !decodeRouteBody(w, r, &in) {
		return
	}
	// The reserved overview ID makes its deletion explicit even when the request is incomplete.
	if in.Revision == nil || *in.Revision < 0 || !shared.ValidID(in.ID) {
		shared.Error(w, 400, "INVALID_REQUEST")
		return
	}
	id := in.ID
	if id == "overview" {
		id = ""
	}
	err := s.Store.DeleteDesignView(r.Context(), r.PathValue("id"), *in.Revision, id)
	s.designViewResult(w, r, *in.Revision, id, err)
}

func (s *Server) designViewResult(w http.ResponseWriter, r *http.Request, revision int, id string, err error) {
	if errors.Is(err, sql.ErrNoRows) {
		shared.Error(w, 409, "DESIGN_ROOM_CHANGED")
		return
	}
	if err != nil {
		shared.Error(w, 503, "STORAGE_UNAVAILABLE")
		return
	}
	s.designEvents.signal(r.PathValue("id"))
	shared.JSON(w, 200, map[string]any{"revision": revision + 1, "diagram_id": id})
}

func viewContext(room store.DesignRoom, active string) (store.DesignView, []store.DesignView, bool) {
	overview := store.DesignView{Title: room.OverviewTitle, Source: store.MermaidSource(room.Elements)}
	if active == "" {
		return overview, room.Diagrams, true
	}
	views := append([]store.DesignView{}, room.Diagrams...)
	if room.OverviewTitle != "" {
		views = append([]store.DesignView{overview}, views...)
	}
	for i, v := range views {
		if v.ID == active {
			return v, append(views[:i], views[i+1:]...), true
		}
	}
	return store.DesignView{}, nil, false
}

// Always reserve space for the active diagram. Other diagrams provide bounded reference material.
func relatedViewContext(views []store.DesignView, budget int) string {
	var b strings.Builder
	for i, v := range views {
		header := "\n\nReference diagram: " + v.Title + "\n"
		share := (budget - b.Len()) / (len(views) - i)
		if len(header) > share {
			continue
		}
		b.WriteString(header)
		n := min(len(v.Source), share-len(header))
		for n < len(v.Source) && !utf8.RuneStart(v.Source[n]) {
			n--
		}
		b.WriteString(v.Source[:n])
	}
	return b.String()
}

// A single worker response can carry several native documents. Keep this envelope
// in source so workers that predate multiple diagrams can use it too.
func splitDesignViews(source string) ([]store.DesignView, bool) {
	const marker = "\n%% New diagram:"
	sections := strings.Split("\n"+strings.ReplaceAll(source, "\r\n", "\n"), marker)
	if len(sections) == 1 {
		return []store.DesignView{{Source: source}}, true
	}
	var views []store.DesignView
	if first := strings.TrimSpace(sections[0]); first != "" {
		views = append(views, store.DesignView{Source: first})
	}
	for _, section := range sections[1:] {
		title, document, ok := strings.Cut(section, "\n")
		title, document = strings.TrimSpace(title), strings.TrimSpace(document)
		if !ok || !validViewTitle(title) || mermaidDirective(document) == "" {
			return nil, false
		}
		views = append(views, store.DesignView{Title: title, Source: document})
	}
	return views, true
}

// An explicit request for a companion view must never overwrite a populated diagram,
// even if the worker omits the new-document marker.
const viewKind = `(?:(?:architecture|component|container|context|sequence|state|class|deployment|entity[ -]relationship|data[ -]flow|c4)\s+)*(?:diagrams?|views?|flowcharts?|erds?|timelines?)\b`

var separateViewRequest = regexp.MustCompile(`(?i)\b(?:add\s+(?:(?:a|an|another|a separate|an additional|a second|a companion|separate)\s+)?|(?:create|draw|sketch|show|make|include|generate)\s+(?:another|a new|the new|an additional|a separate|a second|a companion|separate)\s+)` + viewKind)

func requestsSeparateView(question string) bool {
	for _, match := range separateViewRequest.FindAllStringIndex(question, -1) {
		if !negatedRequest.MatchString(strings.ToLower(strings.ReplaceAll(question[:match[0]], "’", "'"))) {
			return true
		}
	}
	return false
}

func viewCorrection(reply shared.DesignReply, target string, in designAction) string {
	if hint := mermaidCorrection(reply, target, in.EditBoard); hint != "" {
		return hint
	}
	if in.EditBoard && in.active.Source != "" && requestsSeparateView(in.Question) {
		if reply.Source != nil {
			views, ok := splitDesignViews(*reply.Source)
			if ok && len(views) > 0 && views[0].Title != "" {
				return ""
			}
		}
		return "The team requested a separate view. Preserve the active diagram and begin each new document with %% New diagram: followed by a descriptive title."
	}
	return ""
}
