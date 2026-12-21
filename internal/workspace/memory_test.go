package workspace

import (
	"strings"
	"testing"
)

func TestWorkerMemoryEvents(t *testing.T) {
	t.Parallel()
	m := newTestManager(t, Config{ID: "ws_memory", HomeID: "home_test", Token: "workspace-token", DataDir: t.TempDir()})
	first := oomKills("max 45\noom 8\noom_kill 3\noom_group_kill 0\n")
	if !first.known || first.kills != 3 {
		t.Fatal(first)
	}
	for _, input := range []string{"", "oom 9", "oom_group_kill 4", "oom_kill -1", "oom_kill broken"} {
		if s := oomKills(input); s.known || first.increasedSince(s) || s.increasedSince(first) {
			t.Errorf("unavailable counter treated as evidence: %q", input)
		}
	}
	m.mu.Lock()
	for _, sample := range []oomSample{first, first, {}, oomKills("oom_kill 5"), oomKills("oom_kill 0")} {
		m.observeOOMLocked(sample)
	}
	m.mu.Unlock()
	if events := m.events(); len(events) != 1 || events[0].Kind != "workspace.oom_kill" || events[0].TaskID != "" {
		t.Fatalf("unexpected memory events: %+v", events)
	}
}

func TestLowMemoryBuildGuidance(t *testing.T) {
	t.Parallel()
	for _, max := range []string{"", "max", "0", "invalid", "4294967296"} {
		if buildGuidance(max) != "" {
			t.Fatalf("unexpected low-memory guidance for %q", max)
		}
	}
	if guidance := buildGuidance("1073741824\n"); !strings.Contains(guidance, "1024 MiB") || !strings.Contains(guidance, "cargo build -j1") {
		t.Fatal(guidance)
	}
}
