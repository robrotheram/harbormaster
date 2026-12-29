package projectplan

import (
	"strings"
	"testing"
)

func TestPlanLimits(t *testing.T) {
	plan := Plan{Version: 1, Name: strings.Repeat("A", 80)}
	for range 200 {
		plan.Tasks = append(plan.Tasks, Task{Title: "Test", Priority: "normal", Kind: "software"})
	}
	first := &plan.Tasks[0]
	first.Title = strings.Repeat("é", 128)
	first.Description = strings.Repeat("a", 60000)
	for number := 2; number <= 33; number++ {
		first.Dependencies = append(first.Dependencies, Dependency{Task: number, Mode: "decision"})
	}
	if !plan.Valid() {
		t.Fatal("rejected a plan at the limits")
	}
	for name, change := range map[string]func(*Plan){
		"name":        func(p *Plan) { p.Name += "a" },
		"empty":       func(p *Plan) { p.Tasks = nil },
		"count":       func(p *Plan) { p.Tasks = append(p.Tasks, p.Tasks[1]) },
		"title bytes": func(p *Plan) { p.Tasks[0].Title += "a" },
		"description": func(p *Plan) { p.Tasks[0].Description += "a" },
		"dependency count": func(p *Plan) {
			p.Tasks[0].Dependencies = append(p.Tasks[0].Dependencies, Dependency{Task: 34, Mode: "decision"})
		},
	} {
		t.Run(name, func(t *testing.T) {
			over := plan
			over.Tasks = append([]Task(nil), plan.Tasks...)
			change(&over)
			if over.Valid() {
				t.Fatal("accepted invalid plan")
			}
		})
	}
}
