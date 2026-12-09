package shared

import (
	"regexp"
	"strings"
	"time"
)

const DesignAnswerTimeout = 90 * time.Second

type DesignQuestion struct {
	Question  string           `json:"question"`
	Scene     string           `json:"scene"`
	History   []DesignExchange `json:"history,omitempty"`
	Selection *AgentModel      `json:"selection,omitempty"`
}

type BoardChange struct {
	Status   string   `json:"status"`
	Elements []string `json:"elements,omitempty"`
	Removed  int      `json:"removed,omitempty"`
}

// DesignExchange is the shared conversation. The current architecture and brief
// travel separately, so a long discussion does not repeat the graph each turn.
type DesignExchange struct {
	SuggestedTasks []string             `json:"suggested_tasks,omitempty"`
	ReplyToTask    *DesignTaskReference `json:"reply_to_task,omitempty"`
	NewDiagrams    []string             `json:"new_diagrams,omitempty"`
	DiagramID      string               `json:"diagram_id,omitempty"`
	Board          *BoardChange         `json:"board,omitempty"`
	BaseRevision   int                  `json:"base_revision"`
	Revision       int                  `json:"revision"`
	Author         string               `json:"author"`
	Question       string               `json:"question"`
	Reply          string               `json:"reply"`
	FollowUp       string               `json:"follow_up,omitempty"`
}
type DesignTaskReference struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

type DesignNode struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Kind  string `json:"kind"`
}
type DesignFlow struct {
	ID    string `json:"id,omitempty"`
	From  string `json:"from"`
	To    string `json:"to"`
	Label string `json:"label"`
}

// A diagram is a structured edit to the shared diagram.
type DesignDiagram struct {
	Remove []string `json:"remove,omitempty"`
	// Set by the control plane from the board the assistant actually saw.
	BoardVersions map[string]int `json:"board_versions,omitempty"`
	Title         string         `json:"title"`
	Nodes         []DesignNode   `json:"nodes"`
	Flows         []DesignFlow   `json:"flows"`
}
type DesignReply struct {
	Source   *string        `json:"source,omitempty"`
	Proposal string         `json:"proposal"`
	FollowUp string         `json:"follow_up"`
	Brief    string         `json:"brief"`
	Diagram  *DesignDiagram `json:"diagram,omitempty"`
}

var designNodeID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,96}$`)

func (r DesignReply) Valid() bool {
	if strings.TrimSpace(r.Proposal) == "" || len(r.Proposal) > 6000 || len(r.FollowUp) > 1000 || strings.TrimSpace(r.Brief) == "" || len(r.Brief) > 4500 {
		return false
	}
	if r.Source != nil && (!ValidBoardSource(*r.Source) || r.Diagram != nil) {
		return false
	}
	d := r.Diagram
	if d == nil {
		return true
	}
	if strings.TrimSpace(d.Title) == "" || len(d.Title) > 140 || len(d.Nodes)+len(d.Flows)+len(d.Remove) == 0 || len(d.Nodes) > 16 || len(d.Flows) > 32 || len(d.Remove) > 48 {
		return false
	}
	ids := map[string]bool{}
	for _, n := range d.Nodes {
		if !designNodeID.MatchString(n.ID) || ids[n.ID] || strings.TrimSpace(n.Label) == "" || len(n.Label) > 90 {
			return false
		}
		switch n.Kind {
		case "actor", "service", "store", "external":
		default:
			return false
		}
		ids[n.ID] = true
	}
	for _, f := range d.Flows {
		if !designNodeID.MatchString(f.From) || !designNodeID.MatchString(f.To) || (f.ID != "" && (!designNodeID.MatchString(f.ID) || ids[f.ID])) || strings.TrimSpace(f.Label) == "" || len(f.Label) > 100 {
			return false
		}
		if f.ID != "" {
			ids[f.ID] = true
		}
	}
	for _, id := range d.Remove {
		if !designNodeID.MatchString(id) || ids[id] {
			return false
		}
		ids[id] = true
	}
	return true
}

func ValidBoardSource(source string) bool {
	return len(source) <= 50000 && !strings.ContainsRune(source, 0)
}

// Coordinates are fractions of the diagram. A named element also carries a local offset
// so annotations follow that element when Pele lays it out at another viewport width.
type BoardPoint struct {
	Paper    bool    `json:"paper,omitempty"`
	Instance int     `json:"instance,omitempty"`
	X        float64 `json:"x"`
	Y        float64 `json:"y"`
	Anchor   string  `json:"anchor,omitempty"`
	U        float64 `json:"u,omitempty"`
	V        float64 `json:"v,omitempty"`
}

func (p BoardPoint) Valid() bool {
	return p.Instance >= 0 && p.Instance <= 4096 && p.X >= 0 && p.X <= 1 && p.Y >= 0 && p.Y <= 1 && p.U >= 0 && p.U <= 1 && p.V >= 0 && p.V <= 1 && len(p.Anchor) <= 256 && !strings.ContainsRune(p.Anchor, 0)
}

// A label normally sits on its center. A free-canvas pin grows inward from its corner.
type BoardLabelPoint struct {
	BoardPoint
	FromCorner bool `json:"from_corner,omitempty"`
}

type BoardNote struct {
	DiagramID  string           `json:"diagram_id,omitempty"`
	Color      string           `json:"color"`
	LabelPoint *BoardLabelPoint `json:"label_point,omitempty"`
	ID         string           `json:"id"`
	Version    int              `json:"version"`
	Author     string           `json:"author"`
	Text       string           `json:"text"`
	Point      BoardPoint       `json:"point"`
}

// BoardNoteEdit changes only the supplied fields of a versioned note.
type BoardNoteEdit struct {
	DiagramID  string           `json:"diagram_id,omitempty"`
	Color      *string          `json:"color,omitempty"`
	ID         string           `json:"id"`
	Version    int              `json:"version"`
	Text       *string          `json:"text,omitempty"`
	Point      *BoardPoint      `json:"point,omitempty"`
	LabelPoint *BoardLabelPoint `json:"label_point,omitempty"`
	Remove     bool             `json:"remove,omitempty"`
}
