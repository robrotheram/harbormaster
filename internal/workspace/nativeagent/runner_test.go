package nativeagent

import (
	"context"
	"os/exec"
	"testing"
)

func TestAgentExitCause(t *testing.T) {
	t.Parallel()
	killed := exec.Command("sh", "-c", "kill -KILL $$").Run()
	timedOut, stop := context.WithTimeoutCause(t.Context(), 0, errRunTimeout)
	defer stop()
	cancelled, cancel := context.WithCancel(t.Context())
	cancel()
	for _, tc := range []struct {
		ctx  context.Context
		err  error
		want string
	}{
		{timedOut, killed, "EXECUTION_TIMEOUT"},
		{cancelled, killed, "EXECUTION_INTERRUPTED"},
		{t.Context(), killed, "AGENT_KILLED"},
		{t.Context(), exec.Command("sh", "-c", "exit 137").Run(), "NATIVE_AGENT_FAILED"},
	} {
		if got := exitCode(tc.ctx, tc.err, nil, []byte("private diagnostic")); got != tc.want {
			t.Errorf("got %q, want %q", got, tc.want)
		}
	}
}
