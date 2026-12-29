package api

import (
	"agent-workbench/internal/shared"
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
)

func starterRequest(t *testing.T, key string, firstOnly bool) string {
	t.Helper()
	plan, err := os.ReadFile("../../dashboard/src/features/project-plans/london-weather.json")
	if err != nil {
		t.Fatal(err)
	}
	return fmt.Sprintf(`{"idempotency_key":%q,"first_project_only":%t,"plan":%s}`, key, firstOnly, plan)
}

func TestSampleProjectPlansTasksWithoutExecution(t *testing.T) {
	t.Parallel()
	for _, sharedMode := range []bool{false, true} {
		t.Run(fmt.Sprintf("shared=%t", sharedMode), func(t *testing.T) {
			s, rt := setup(t)
			if sharedMode {
				s.cfg.SharedWorkspaceID = "ws_shared"
			}
			body := starterRequest(t, "sample-test", true)
			res := humanRequest(t, s, "alice@example.com", "POST", "/v1/projects/import", body)
			var project shared.Project
			if res.Code != 201 || json.Unmarshal(res.Body.Bytes(), &project) != nil || project.PlanDigest == "" {
				t.Fatal(res.Code, res.Body)
			}
			res = humanRequest(t, s, "alice@example.com", "GET", "/v1/board?project_id="+project.ID, "")
			var list struct {
				Items []boardCard `json:"items"`
			}
			if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &list) != nil || len(list.Items) != 8 {
				t.Fatal(res.Code, res.Body)
			}
			if project.Name != "London Weather" {
				t.Fatal(project.Name)
			}
			room, err := s.Store.DesignRoom(t.Context(), project.ID, -1)
			if err != nil || room.ReportRevision != 0 || room.Report != "" || room.Revision != 0 || string(room.Elements) != "[]" {
				t.Fatal("unexpected sample design", room, err)
			}
			features, err := s.Store.Features(t.Context(), project.ID)
			if err != nil || len(features) != 0 {
				t.Fatal(features, err)
			}
			kinds := map[string]int{}
			numbers := map[int]string{}
			for _, card := range list.Items {
				kinds[card.Work.Kind]++
				numbers[card.Number] = card.ID
			}
			if len(numbers) != 8 || kinds["data-science"] != 3 || kinds["desktop"] != 2 {
				t.Fatal(numbers, kinds)
			}
			wantDeps := map[int][]int{2: {1}, 3: {1}, 5: {2, 4}, 6: {5}, 7: {6}, 8: {6, 7}}
			for _, card := range list.Items {
				if card.Title == "" || card.Description == nil || *card.Description == "" || card.Priority == "" || card.Owner != "" || card.Stage != "planned" || card.Work.State != "planned" || card.Work.WorkspaceID != "" || card.Work.LatestAttemptID != "" || card.Work.SpecificationPath != "" {
					t.Fatalf("invalid planning card: %+v", card)
				}
				want := wantDeps[card.Number]
				if card.Number < 1 || card.Number > 8 || len(card.Dependencies) != len(want) {
					t.Fatalf("unexpected ticket or dependencies: %+v", card)
				}
				for _, number := range want {
					if !slices.Contains(card.Dependencies, numbers[number]) {
						t.Fatalf("ticket %d missing dependency %d", card.Number, number)
					}
				}
			}
			other := starterRequest(t, "another-tab", true)
			res = humanRequest(t, s, "alice@example.com", "POST", "/v1/projects/import", other)
			if res.Code != 409 || !strings.Contains(res.Body.String(), "PROJECT_ALREADY_EXISTS") {
				t.Fatal("second starter should be blocked", res.Code, res.Body)
			}
			// Retrying creation must neither duplicate tasks nor overwrite user edits.
			card := list.Items[0]
			card.Title = "My edited task"
			if err := s.Store.SaveBoardItem(t.Context(), card.BoardItem, card.Revision); err != nil {
				t.Fatal(err)
			}
			res = humanRequest(t, s, "alice@example.com", "POST", "/v1/projects/import", body)
			var retry shared.Project
			if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &retry) != nil || retry.ID != project.ID {
				t.Fatal(res.Code, res.Body)
			}
			saved, err := s.Store.BoardItem(t.Context(), project.ID, card.ID)
			if err != nil || saved.Title != "My edited task" {
				t.Fatal("retry overwrote edit", saved, err)
			}
			var count int
			if err := s.Store.DB.QueryRow(`SELECT COUNT(*) FROM work_items WHERE project_id=$1`, project.ID).Scan(&count); err != nil || count != 8 {
				t.Fatal(count, err)
			}
			if !sharedMode {
				res = request(t, s, "POST", "/v1/work-items/"+card.ID+"/run", fmt.Sprintf(`{"project_id":%q,"idempotency_key":"run-plan"}`, project.ID))
				checkStatus(t, res, 409)
			}
			if err := s.Store.DB.QueryRow(`SELECT COUNT(*) FROM work_attempts`).Scan(&count); err != nil || count != 0 {
				t.Fatal("sample queued work", count, err)
			}
			workers, err := s.Store.Workspaces(t.Context())
			if err != nil || len(workers) != 0 || rt.starts != 0 {
				t.Fatal("sample started compute", workers, rt.starts, err)
			}
			res = humanRequest(t, s, "outsider@example.com", "GET", "/v1/board?project_id="+project.ID, "")
			checkStatus(t, res, 404)
			res = humanRequest(t, s, "alice@example.com", "POST", "/v1/projects/import", strings.Replace(body, "Chart the July heatwave", "Revised title", 1))
			checkStatus(t, res, 409)
			res = humanRequest(t, s, "alice@example.com", "POST", "/v1/projects", `{"name":"London Weather","idempotency_key":"sample-test"}`)
			checkStatus(t, res, 409)
		})
	}
}

func TestSampleProjectCreationRollsBackIfTasksFail(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	// Fail after one task has been inserted, proving the entire sample is atomic.
	_, err := s.Store.DB.Exec(`CREATE TRIGGER fail_sample BEFORE INSERT ON board_items WHEN NEW.metadata LIKE '%Chart the July heatwave%' BEGIN SELECT RAISE(ABORT, 'test failure'); END`)
	if err != nil {
		t.Fatal(err)
	}
	res := request(t, s, "POST", "/v1/projects/import", starterRequest(t, "rollback-sample", false))
	checkStatus(t, res, 503)
	if _, err := s.Store.ProjectByKey(t.Context(), "rollback-sample"); err == nil {
		t.Fatal("partial project retained")
	}
	for _, table := range []string{"work_items", "board_items", "design_rooms", "work_references", "features", "feature_work"} {
		var count int
		if err := s.Store.DB.QueryRow("SELECT COUNT(*) FROM " + table).Scan(&count); err != nil || count != 0 {
			t.Fatal("partial sample retained", table, count, err)
		}
	}
}

func TestImportProjectValidatesAndRemapsDependencies(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	const body = `{"idempotency_key":"roadmap","plan":{"version":1,"name":"Roadmap","tasks":[
    {"title":"Publish","description":"Release notes","kind":"software","priority":"low","dependencies":[{"task":2,"mode":"integrated"}]},
    {"title":"Research","kind":"research","priority":"high"}]}}`
	const path = "/v1/projects/import"
	for _, change := range [][2]string{
		{`"version":1`, `"version":2`}, {`"task":2`, `"task":1`}, {`"task":2`, `"task":3`}, {`"task":2`, `"task":0`},
		{`"integrated"`, `"unknown"`}, {`"software"`, `"unknown"`}, {`"high"`, `"urgent"`},
		{`"Publish"`, `"  "`}, {`"Publish"`, `"Publish","workspace_id":"foreign"`},
		{`"Publish"`, `"Publish","owner":"alice"`}, {`"Publish"`, `"Publish","state":"running"`},
		{`"task":2`, `"task":2,"mode":"related"},{"task":2`},
	} {
		checkStatus(t, request(t, s, "POST", path, strings.Replace(body, change[0], change[1], 1)), 400)
	}
	if _, err := s.Store.ProjectByKey(t.Context(), "roadmap"); err == nil {
		t.Fatal("invalid import created a project")
	}
	s.cfg.ProjectCreatorEmails = map[string]bool{"alice@example.com": true}
	checkStatus(t, humanRequest(t, s, "bob@example.com", "POST", path, body), 403)
	s.cfg.MaxProjectsPerUser = 1
	res := humanRequest(t, s, "alice@example.com", "POST", path, body)
	checkStatus(t, res, 201)
	var project shared.Project
	if err := json.Unmarshal(res.Body.Bytes(), &project); err != nil {
		t.Fatal(err)
	}
	res = humanRequest(t, s, "alice@example.com", "GET", "/v1/board?project_id="+project.ID, "")
	var board struct{ Items []boardCard }
	if err := json.Unmarshal(res.Body.Bytes(), &board); err != nil || len(board.Items) != 2 {
		t.Fatal(res.Body)
	}
	a, b := board.Items[0], board.Items[1]
	if b.Number == 1 {
		a, b = b, a
	}
	if a.Title != "Publish" || a.Description == nil || *a.Description != "Release notes" || b.Title != "Research" || !slices.Equal(a.Dependencies, []string{b.ID}) || a.DependencyMode(b.ID) != "integrated" || rt.starts != 0 {
		t.Fatal(board)
	}
	checkStatus(t, humanRequest(t, s, "alice@example.com", "POST", path, body), 200)
	checkStatus(t, humanRequest(t, s, "alice@example.com", "POST", path, strings.Replace(body, "roadmap", "second", 1)), 429)
}
