package shared

import "testing"

func TestWorkspaceTryLockSkipsWholeBusySet(t *testing.T) {
	t.Parallel()
	var locks WorkspaceLocks
	release := locks.Lock("ws_a")
	if locks.TryLock("work:a", "ws_a") != nil {
		t.Fatal("overlapping claim succeeded")
	}
	other := locks.TryLock("work:a", "work:a")
	if other == nil {
		t.Fatal("failed claim left a partial lock")
	}
	if locks.TryLock("work:a") != nil {
		t.Fatal("duplicate claim succeeded")
	}
	other()
	release()
	retry := locks.TryLock("ws_a", "work:a")
	if retry == nil {
		t.Fatal("released keys stayed busy")
	}
	retry()
}
