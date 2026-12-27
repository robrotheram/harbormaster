package workspace

import (
	"context"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"agent-workbench/internal/shared"
)

// Statistics are optional hints. Use the prepared tree, never the live checkout,
// and skip expensive diffs instead of changing the approval result.
func (p approvalRepository) reviewStats(base, rel string, files []shared.WorktreeReviewFile) {
	if len(files) == 0 || len(files) > 500 {
		return
	}
	ctx, cancel := context.WithTimeout(p.task.ctx, time.Second)
	defer cancel()
	p.task.ctx = ctx
	out, err := p.task.run(nil, 128<<10, "diff", "--numstat", "--no-renames", "-z", base, p.tree, "--")
	if err != nil || out.Overflow {
		return
	}
	applyReviewStats(string(out.Data), rel, files)
}

func applyReviewStats(data, rel string, files []shared.WorktreeReviewFile) {
	index := make(map[string]*shared.WorktreeReviewFile, len(files))
	for i := range files {
		index[files[i].Path] = &files[i]
	}
	for entry := range strings.SplitSeq(data, "\x00") {
		fields := strings.SplitN(entry, "\t", 3)
		if len(fields) != 3 {
			continue
		}
		f := index[filepath.Join(rel, fields[2])]
		added, aerr := strconv.Atoi(fields[0])
		deleted, derr := strconv.Atoi(fields[1])
		if f != nil && aerr == nil && derr == nil && added >= 0 && deleted >= 0 {
			f.Added, f.Deleted = &added, &deleted
		}
	}
}
