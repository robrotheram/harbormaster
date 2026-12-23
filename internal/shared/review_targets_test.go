package shared

import "testing"

func TestValidReviewTargets(t *testing.T) {
	for _, s := range []string{"", "task/work_xyz", "refs/heads/main", "HEAD", "..", "main~1", "main:path", "@{1}", "next/.bad", "nested//name", "abc.lock", "foo/", "foo\nbar", "-f", "/main", "main^{tree}"} {
		if ValidReviewTargets(map[string]string{"": s}) {
			t.Errorf("unsafe target accepted: %q", s)
		}
	}
	if !ValidReviewTargets(map[string]string{"": "main", "api": "release/2.4", "web": "next-ui"}) {
		t.Fatal("rejected supported targets")
	}
}
