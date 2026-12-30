package main

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestReviewReaderScope(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	h := reviewReaderHandler("proj_one", "reader-token", dir)
	for _, tc := range []struct {
		project, token, action, extra string
		status                        int
	}{
		{"proj_one", "other", "approval-preview", "", 401},
		{"proj_two", "reader-token", "approval-preview", "", 404},
		{"proj_one", "reader-token", "approval-preview", "", 409},
		{"proj_one", "reader-token", "security-scan", `,"version":"` + strings.Repeat("a", 64) + `"`, 409},
		{"proj_one", "reader-token", "approval-preview", `,"version":"` + strings.Repeat("a", 64) + `","path":"private.txt"`, 400},
		{"proj_one", "reader-token", "approve", `,"version":"` + strings.Repeat("a", 64) + `","attempt":"a"`, 400},
	} {
		req := httptest.NewRequest("POST", "/v1/projects/"+tc.project+"/checkout", strings.NewReader(`{"action":"repository","checkout":"work_example","query":{"review":{"action":"`+tc.action+`"`+tc.extra+`}}}`))
		req.Header.Set("Authorization", "Bearer "+tc.token)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != tc.status {
			t.Fatalf("%s got %d %s", tc.action, w.Code, w.Body)
		}
	}
}
