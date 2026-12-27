package workspace

import (
	"testing"

	"agent-workbench/internal/shared"
)

func TestReviewStatsPreserveZeroAndUnknown(t *testing.T) {
	t.Parallel()
	files := []shared.WorktreeReviewFile{{Path: "api/a.go"}, {Path: "api/lib.bin"}, {Path: "api/missing"}, {Path: "api/tab\tname"}, {Path: "api/empty"}}
	applyReviewStats("0\t124\ta.go\x00-\t-\tlib.bin\x00bad\t1\tmissing\x002\t3\ttab\tname\x000\t0\tempty\x00", "api", files)
	if *files[0].Added != 0 || *files[0].Deleted != 124 || files[1].Added != nil || files[2].Deleted != nil || *files[3].Deleted != 3 || *files[4].Added != 0 {
		t.Fatal(files)
	}
}
