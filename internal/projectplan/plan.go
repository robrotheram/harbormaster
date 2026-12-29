// Package projectplan describes portable ticket plans. References are one-based
// positions within this file, never IDs from a project or worker.
package projectplan

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
	"unicode/utf8"

	"agent-workbench/internal/shared"
)

type Plan struct {
	Version int    `json:"version"`
	Name    string `json:"name"`
	Tasks   []Task `json:"tasks"`
}

type Task struct {
	Title        string       `json:"title"`
	Description  string       `json:"description"`
	Kind         string       `json:"kind"`
	Priority     string       `json:"priority"`
	Dependencies []Dependency `json:"dependencies"`
}

type Dependency struct {
	Task int    `json:"task"`
	Mode string `json:"mode"`
}

func validLine(s string, limit int) bool {
	return strings.TrimSpace(s) != "" && len(s) <= limit && utf8.ValidString(s) && !strings.ContainsAny(s, "\r\n\x00")
}

func (p Plan) Valid() bool {
	if p.Version != 1 || !validLine(p.Name, 80) || len(p.Tasks) == 0 || len(p.Tasks) > 200 {
		return false
	}
	for i, t := range p.Tasks {
		if !validLine(t.Title, 256) || len(t.Description) > 60000 || !utf8.ValidString(t.Description) || strings.ContainsRune(t.Description, 0) || !shared.ValidWorkKind(t.Kind) {
			return false
		}
		if t.Priority != "normal" && t.Priority != "low" && t.Priority != "high" || len(t.Dependencies) > 32 {
			return false
		}
		seen := map[int]bool{}
		for _, d := range t.Dependencies {
			if d.Task < 1 || d.Task > len(p.Tasks) || d.Task == i+1 || seen[d.Task] {
				return false
			}
			if d.Mode != "related" && d.Mode != "decision" && d.Mode != "integrated" {
				return false
			}
			seen[d.Task] = true
		}
	}
	return true
}

// Digest identifies the original request even after members edit the tickets.
func (p Plan) Digest() string {
	data, _ := json.Marshal(p)
	digest := sha256.Sum256(data)
	return hex.EncodeToString(digest[:])
}
