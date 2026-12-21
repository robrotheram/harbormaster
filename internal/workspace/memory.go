package workspace

import (
	"fmt"
	"os"
	"strconv"
	"strings"
)

type oomSample struct {
	kills uint64
	known bool
}

func (s oomSample) increasedSince(previous oomSample) bool {
	return s.known && previous.known && s.kills > previous.kills
}

// Use the worker's cgroup v2 counters. An absent counter gives no evidence
// about the cause of a process exit.
func readOOMKills() oomSample {
	data, err := os.ReadFile("/sys/fs/cgroup/memory.events")
	if err != nil {
		return oomSample{}
	}
	return oomKills(string(data))
}

func oomKills(events string) oomSample {
	for line := range strings.SplitSeq(events, "\n") {
		fields := strings.Fields(line)
		if len(fields) == 2 && fields[0] == "oom_kill" {
			n, err := strconv.ParseUint(fields[1], 10, 64)
			return oomSample{kills: n, known: err == nil}
		}
	}
	return oomSample{}
}

// A build or desktop process may be killed even if the agent survives.
// This is a worker-level event and cannot identify the victim.
func (m *Manager) observeOOMLocked(sample oomSample) {
	if !sample.known {
		return
	}
	if sample.increasedSince(m.lastOOM) {
		m.event("workspace", "workspace.oom_kill", "", "", "")
	}
	m.lastOOM = sample
}

func buildGuidance(memoryMax string) string {
	limit, err := strconv.ParseUint(strings.TrimSpace(memoryMax), 10, 64)
	if err != nil || limit < 1<<20 || limit > 1<<30 {
		return ""
	}
	return fmt.Sprintf("This worker shares %d MiB of memory across the agent, builds and previews. Use one build job at a time. For Rust development builds that do not need debug symbols, consider CARGO_PROFILE_DEV_DEBUG=0 cargo build -j1. Keep changes to build flags local to the command.\n\n", limit>>20)
}
