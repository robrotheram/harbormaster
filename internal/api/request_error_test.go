package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"agent-workbench/internal/shared"
)

func TestCodedErrorResponses(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name      string
		write     func(http.ResponseWriter, error)
		err       error
		status    int
		code      string
		retryable bool
		bodyOnly  bool
	}{
		{
			name: "forge transport failure", write: forgeGatewayFailure.write,
			err: errors.New("private upstream diagnostics"), status: http.StatusBadGateway, code: "FORGE_UNAVAILABLE", retryable: false,
		}, {
			name: "wrapped runtime error", write: runtimeFailure.write,
			err:    fmt.Errorf("starting workspace: %w", shared.CodedError{Status: http.StatusTooManyRequests, Code: "QUOTA_EXCEEDED"}),
			status: http.StatusTooManyRequests,
			code:   "QUOTA_EXCEEDED", retryable: false,
		},
		{
			name: "uncoded runtime error", write: runtimeFailure.write,
			err:    errors.New("QUOTA_EXCEEDED"),
			status: http.StatusServiceUnavailable,
			code:   "RUNTIME_UNAVAILABLE", retryable: true,
		},
		{
			name: "internal runtime code", write: runtimeFailure.write,
			err:    shared.CodedError{Code: "STOP_UNCONFIRMED"},
			status: http.StatusServiceUnavailable,
			code:   "RUNTIME_UNAVAILABLE", retryable: true,
		},
		{
			name: "create body only", write: func(w http.ResponseWriter, err error) { requestFailure.write(w, workWorkspaceCreateError{err}) },
			err:    &shared.CodedError{Status: http.StatusConflict, Code: "WORKSPACE_BUSY"},
			status: http.StatusConflict,
			code:   "WORKSPACE_BUSY", retryable: false,
			bodyOnly: true,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			w := httptest.NewRecorder()
			w.Header().Set("Retry-After", "30")
			tc.write(w, tc.err)
			var body struct {
				Code      string
				Message   string
				Retryable *bool
			}
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if w.Code != tc.status || body.Code != tc.code || body.Message == "" || body.Retryable == nil || *body.Retryable != tc.retryable {
				t.Fatalf("unexpected error response: %d %s", w.Code, w.Body)
			}
			contentType, cacheControl := "application/json", "no-store"
			if tc.bodyOnly {
				contentType, cacheControl = "", ""
			}
			h := w.Result().Header
			if h.Get("Retry-After") != "30" || h.Get("Content-Type") != contentType || h.Get("Cache-Control") != cacheControl {
				t.Fatalf("unexpected headers: %v", h)
			}
		})
	}
}
