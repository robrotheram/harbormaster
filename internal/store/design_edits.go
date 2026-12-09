package store

import (
	"encoding/json"
	"errors"
	"math"

	"agent-workbench/internal/shared"
)

// Compatibility for structured graph patches from workers running an older image.
type roomElement map[string]any

func (e roomElement) str(k string) string  { v, _ := e[k].(string); return v }
func (e roomElement) num(k string) float64 { v, _ := e[k].(float64); return v }

func (e roomElement) binding(k string) string {
	b, _ := e[k].(map[string]any)
	id, _ := b["elementId"].(string)
	return id
}
func editDesignScene(raw string, edit *shared.DesignDiagram) (string, error) {
	var scene []roomElement
	if err := json.Unmarshal([]byte(raw), &scene); err != nil {
		return "", err
	}
	byID := map[string]roomElement{}
	labels := map[string]roomElement{}
	bottom := float64(0)
	for _, e := range scene {
		byID[e.str("id")] = e
		if e["isDeleted"] == true {
			continue
		}
		if id := e.str("containerId"); id != "" {
			labels[id] = e
		}
		bottom = math.Max(bottom, e.num("y")+e.num("height"))
	}
	writable := func(e roomElement) bool {
		return e != nil && e["locked"] != true && e["isDeleted"] != true && (edit.BoardVersions == nil || int(e.num("version")) == edit.BoardVersions[e.str("id")])
	}
	canEdit := func(e roomElement) bool {
		return writable(e) && (labels[e.str("id")] == nil || writable(labels[e.str("id")]))
	}
	bump := func(e roomElement) { e["version"] = e.num("version") + 1 }
	add := func(id, kind, label string, x, y, w, h float64) roomElement {
		e := roomElement{"id": id, "type": kind, "text": label, "version": float64(1), "x": x, "y": y, "width": w, "height": h}
		scene = append(scene, e)
		byID[id] = e
		return e
	}
	rename := func(e roomElement, label string) {
		container := e
		if l := labels[e.str("id")]; l != nil {
			e = l
		}
		if e.str("text") != label || (e.str("originalText") != "" && e.str("originalText") != label) {
			if e.str("id") != container.str("id") {
				bump(container)
			}
			e["text"] = label
			e["originalText"] = label
			bump(e)
		}
	}
	for _, id := range edit.Remove {
		if e := byID[id]; canEdit(e) {
			e["isDeleted"] = true
			bump(e)
			if l := labels[id]; l != nil {
				l["isDeleted"] = true
				bump(l)
			}
		}
	}
	// Lay out newly introduced components by data-flow depth. Keep all
	// existing geometry, including hand-drawn arrangements, in place.
	ranks := map[string]int{}
	for _, n := range edit.Nodes {
		if byID[n.ID] == nil {
			ranks[n.ID] = 0
		}
	}
	placed := map[string]bool{}
	for range edit.Nodes {
		progress := false
		for _, n := range edit.Nodes {
			if _, newNode := ranks[n.ID]; !newNode || placed[n.ID] {
				continue
			}
			rank, ready := 0, true
			for _, f := range edit.Flows {
				if f.To != n.ID || f.From == n.ID {
					continue
				}
				if p, ok := ranks[f.From]; ok {
					if !placed[f.From] {
						ready = false
						break
					}
					rank = max(rank, p+1)
				}
			}
			if ready {
				ranks[n.ID] = rank
				placed[n.ID] = true
				progress = true
			}
		}
		if !progress {
			break
		}
	}
	rows := map[int]int{}
	for _, n := range edit.Nodes {
		if e := byID[n.ID]; e != nil {
			if canEdit(e) {
				rename(e, n.Label)
			}
			continue
		}
		rank := ranks[n.ID]
		y := bottom + 64 + float64(rows[rank])*144
		rows[rank]++
		kind := "rectangle"
		if n.Kind == "actor" {
			kind = "ellipse"
		}
		e := add(n.ID, kind, n.Label, 48+float64(rank)*310, y, 180, 70)
		e["kind"] = n.Kind
	}
	for _, f := range edit.Flows {
		source, target := byID[f.From], byID[f.To]
		if source == nil || target == nil || source["isDeleted"] == true || target["isDeleted"] == true {
			continue
		}
		id := f.ID
		if id == "" {
			for _, existing := range scene {
				if existing["isDeleted"] != true && existing.str("type") == "arrow" && existing.binding("startBinding") == f.From && existing.binding("endBinding") == f.To && (existing.str("text") == f.Label || labels[existing.str("id")].str("originalText") == f.Label) {
					id = existing.str("id")
					break
				}
			}
			if id == "" {
				id = shared.NewID("arrow_")
			}
		}
		e := byID[id]
		if e == nil {
			e = add(id, "arrow", f.Label, 0, 0, 0, 0)
		} else if !canEdit(e) {
			continue
		}
		rename(e, f.Label)
		for key, ref := range map[string]string{"startBinding": f.From, "endBinding": f.To} {
			b, _ := e[key].(map[string]any)
			if b["elementId"] != ref {
				e[key] = map[string]any{"elementId": ref}
				bump(e)
			}
		}
	}
	for _, e := range scene {
		if e["isDeleted"] == true {
			continue
		}
		if e.str("type") == "arrow" {
			for _, k := range []string{"startBinding", "endBinding"} {
				if target := byID[e.binding(k)]; target != nil && target["isDeleted"] == true {
					delete(e, k)
					bump(e)
				}
			}
		}

	}
	if len(scene) > 4000 {
		return "", errors.New("diagram exceeds room element limit")
	}
	b, err := json.Marshal(scene)
	return string(b), err
}
