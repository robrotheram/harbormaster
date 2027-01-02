package store

import (
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"sync"
	"testing"

	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/shared"
)

func TestBuildSpaces(t *testing.T) {
	t.Parallel()
	testBuildSpaces(t, openStore(t, filepath.Join(t.TempDir(), "spaces.db")))
}

func testBuildSpaces(t *testing.T, s *Store) {
	t.Helper()
	ctx := t.Context()
	const project, actor = "prj_build_spaces", "alice"
	if err := s.CreateProject(ctx, shared.Project{ID: project, Name: "Build spaces"}, "build-spaces"); err != nil {
		t.Fatal(err)
	}
	owns := func(w shared.WorkItem) bool { return w.ControllerID == actor }
	save := func(id, name, work string) (BuildSpace, error) {
		return s.SaveBuildSpace(ctx, project, actor, id, name, work, owns)
	}
	repo := orchestration.Repository{DB: s.DB}
	var ids []string
	for i := range 9 {
		item, _, err := repo.CreateWork(ctx, shared.WorkItem{
			ProjectID: project, WorkspaceID: "ws_agent", ControllerID: actor, Kind: "software",
		}, fmt.Sprintf("build-%d", i))
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, item.ID)
	}
	// A burst of independent agents and retries must neither lose nor
	// duplicate associations. Everything starts with a saved empty thread.
	var wg sync.WaitGroup
	for _, work := range ids[:8] {
		for range 2 {
			wg.Go(func() {
				space, err := save("checkout", "Guest checkout", work)
				if err != nil || !slices.Contains(space.WorkIDs, work) {
					t.Error("attach failed", work, space, err)
				}
			})
		}
	}
	wg.Wait()
	space, err := save("checkout", "New name", "")
	if err != nil || len(space.WorkIDs) != 8 {
		t.Fatal("lost work", space, err)
	}
	space, err = save("checkout", "Original name", ids[0])
	if err != nil || space.Name != "New name" || len(space.WorkIDs) != 8 {
		t.Fatal("retry undid rename", space, err)
	}
	// A competing claim rolls back its provisional space.
	var claims [2]error
	for i := range claims {
		wg.Go(func() {
			_, claims[i] = save(fmt.Sprintf("space-%d", i), "Another workspace", ids[8])
		})
	}
	wg.Wait()
	if !((claims[0] == nil && errors.Is(claims[1], ErrBuildSpaceConflict)) ||
		(claims[1] == nil && errors.Is(claims[0], ErrBuildSpaceConflict))) {
		t.Fatal("wrong competing claim results", claims)
	}
	spaces, err := s.BuildSpaces(ctx, project, actor, owns)
	if err != nil || len(spaces) != 2 || len(spaces[0].WorkIDs) != 8 || len(spaces[1].WorkIDs) != 1 {
		t.Fatal("lost work or left an empty space", spaces, err)
	}
	rows, err := s.DashboardWork(ctx, actor, true)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range space.WorkIDs {
		if !slices.ContainsFunc(rows, func(row TodayWork) bool {
			return row.Work.ID == id && row.SpaceID == space.ID && row.SpaceName == space.Name
		}) {
			t.Fatalf("missing workspace for %s on Today", id)
		}
	}
	// Only one worker may win when two clients attach the first thread
	// concurrently. A rejected attachment must leave its chat ungrouped.
	var threads [2]string
	for i := range threads {
		item, _, err := repo.CreateWork(ctx, shared.WorkItem{
			ProjectID: project, WorkspaceID: fmt.Sprintf("ws_%d", i), ControllerID: actor, Kind: "software",
		}, fmt.Sprintf("race-%d", i))
		if err != nil {
			t.Fatal(err)
		}
		threads[i] = item.ID
	}
	for i, work := range threads {
		wg.Go(func() {
			_, claims[i] = save("race", "Orders", work)
		})
	}
	wg.Wait()
	if !((claims[0] == nil && errors.Is(claims[1], ErrBuildSpaceWorker)) ||
		(claims[1] == nil && errors.Is(claims[0], ErrBuildSpaceWorker))) {
		t.Fatal("expected a single workspace worker", claims)
	}
	for i, id := range threads {
		if grouped, err := s.InBuildSpace(ctx, project, actor, id); err != nil || grouped != (claims[i] == nil) {
			t.Fatal("incorrect membership after concurrent attach", id, grouped, err)
		}
	}
	if err := s.DeleteStopped(ctx, nil, project); err != nil {
		t.Fatal(err)
	}
	if _, err := save("new", "Removed", ids[0]); !errors.Is(err, ErrNotFound) {
		t.Fatal("deleted project accepted new workspace", err)
	}
	var count int
	err = s.DB.QueryRowContext(ctx, `SELECT (SELECT COUNT(*) FROM build_spaces WHERE project_id=$1)
		+ (SELECT COUNT(*) FROM build_space_work WHERE project_id=$1)`, project).Scan(&count)
	if err != nil || count != 0 {
		t.Fatal("project deletion retained private workspace records", count, err)
	}
}
