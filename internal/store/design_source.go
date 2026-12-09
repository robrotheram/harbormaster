package store

import (
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
)

type boardCell struct {
	ID, Type, Text, OriginalText, Name, Kind, ContainerID string
	IsDeleted                                             bool
	StartBinding, EndBinding                              *struct{ ElementID string }
}

func SourceScene(source string, revision int) json.RawMessage {
	b, _ := json.Marshal([]roomElement{{"id": "board", "type": "mermaid", "text": source, "version": revision}})
	return b
}
func IsSourceScene(scene json.RawMessage) bool {
	var cells []boardCell
	return json.Unmarshal(scene, &cells) == nil && len(cells) == 1 && cells[0].Type == "mermaid"
}

var mermaidID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,96}$`)

// Existing drawings stay intact until someone explicitly publishes a source edit.
func MermaidSource(scene json.RawMessage) string {
	var cells []boardCell
	if json.Unmarshal(scene, &cells) != nil {
		return ""
	}
	if len(cells) == 1 && cells[0].Type == "mermaid" {
		return cells[0].Text
	}
	ids, labels := map[string]string{}, map[string]string{}
	for _, c := range cells {
		if !c.IsDeleted && c.ContainerID != "" {
			labels[c.ContainerID] = c.Text
		}
	}
	var out strings.Builder
	out.WriteString("flowchart LR\n")
	escape := strings.NewReplacer("&", "#38;", "#", "#35;", "\"", "#quot;", "|", "#124;", "<", "#60;", ">", "#62;", "\r", " ", "\n", " ")
	for _, c := range cells {
		if c.IsDeleted || c.ContainerID != "" || c.Type == "layer" || c.Type == "arrow" || c.Type == "line" {
			continue
		}
		id := "node_" + c.ID
		if !mermaidID.MatchString(c.ID) {
			id = "legacy_" + hex.EncodeToString([]byte(c.ID))
		}
		ids[c.ID] = id
		label := labels[c.ID]
		if label == "" {
			label = c.Text
		}
		if label == "" {
			label = c.Name
		}
		if label == "" {
			label = c.Type
		}
		left, right := "[", "]"
		if c.Kind == "store" {
			left, right = "[(", ")]"
		} else if c.Type == "ellipse" {
			left, right = "([", "])"
		}
		fmt.Fprintf(&out, "  %s%s\"%s\"%s\n", id, left, escape.Replace(label), right)
	}
	for _, c := range cells {
		if c.IsDeleted || c.StartBinding == nil || c.EndBinding == nil {
			continue
		}
		a, b := ids[c.StartBinding.ElementID], ids[c.EndBinding.ElementID]
		if a == "" || b == "" {
			continue
		}
		label := labels[c.ID]
		if label == "" {
			label = c.Text
		}
		edge := "-->"
		if label != "" {
			edge += "|\"" + escape.Replace(label) + "\"|"
		}
		fmt.Fprintf(&out, "  %s %s %s\n", a, edge, b)
	}
	if len(ids) == 0 {
		return ""
	}
	return out.String()
}
