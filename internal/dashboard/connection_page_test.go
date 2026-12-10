package dashboard

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestConnectionRecoveryPreservesAPIContracts(t *testing.T) {
	handler, err := NewInteractiveHandler("http://127.0.0.1:1", "http://127.0.0.1:1", "test-control-secret")
	if err != nil {
		t.Fatal(err)
	}
	for _, host := range []string{"preview-test.localhost:5191", "ws-0123456789abcdef0123456789abcdef.localhost:5191"} {
		for _, browser := range []bool{false, true} {
			req := httptest.NewRequest("GET", "http://"+host+"/", nil)
			if browser {
				req.Header.Set("Sec-Fetch-Dest", "document")
				req.Header.Set("Accept", "text/html")
			}
			out := httptest.NewRecorder()
			handler.ServeHTTP(out, req)
			if out.Code != 401 {
				t.Fatalf("%s navigation=%v: %d", host, browser, out.Code)
			}
			body := out.Body.String()
			if strings.Contains(body, "test-control-secret") {
				t.Fatal("control credential exposed")
			}
			if browser {
				for _, want := range []string{`<html lang="en">`, `name="viewport"`, `<main`, `http://localhost:5191/app/`, `Support details`} {
					if !strings.Contains(body, want) {
						t.Fatalf("missing recovery markup %s", want)
					}
				}
				if !strings.HasPrefix(out.Header().Get("Content-Type"), "text/html") || strings.Contains(out.Header().Get("Content-Security-Policy"), "unsafe-inline") {
					t.Fatal("unsafe recovery policy")
				}
			} else if !strings.HasPrefix(out.Header().Get("Content-Type"), "application/json") {
				t.Fatal("API error became HTML")
			}
		}
		for _, path := range []string{"/connect", "/connect.js", "/_workbench/connection.css"} {
			req := httptest.NewRequest("GET", "http://"+host+path, nil)
			out := httptest.NewRecorder()
			handler.ServeHTTP(out, req)
			if out.Code != 200 || out.Header().Get("Cache-Control") != "no-store" || out.Header().Get("X-Content-Type-Options") != "nosniff" {
				t.Fatalf("connection resource %s: %d %v", path, out.Code, out.Header())
			}
		}
		req := httptest.NewRequest("POST", "http://"+host+"/connect", strings.NewReader(`{"ticket":"invalid"}`))
		req.Header.Set("Origin", "http://"+host)
		req.Header.Set("X-Workbench-Request", "1")
		req.Header.Set("Accept", "text/html")
		req.Header.Set("Sec-Fetch-Dest", "document")
		out := httptest.NewRecorder()
		handler.ServeHTTP(out, req)
		if out.Code != 403 || !strings.HasPrefix(out.Header().Get("Content-Type"), "application/json") {
			t.Fatal("ticket exchange contract changed")
		}
	}
}

func TestExpiredPreviewNavigationExplainsRecovery(t *testing.T) {
	p := newPreviewIngress(http.DefaultClient, "http://127.0.0.1:1", "secret")
	p.sessions["old"] = previewBinding{Host: "preview-test.localhost", Expiry: time.Now().Add(-time.Minute)}
	req := httptest.NewRequest("GET", "http://preview-test.localhost/", nil)
	req.Header.Set("Sec-Fetch-Dest", "iframe")
	req.Header.Set("Accept", "text/html")
	req.AddCookie(&http.Cookie{Name: "awb_preview", Value: "old"})
	out := httptest.NewRecorder()
	p.serve(out, req)
	if out.Code != 401 || !strings.Contains(out.Body.String(), `data-code="SESSION_EXPIRED"`) || !strings.Contains(out.Body.String(), "Your preview session has ended") {
		t.Fatal(out.Code, out.Body.String())
	}
	if !strings.Contains(out.Header().Get("Content-Security-Policy"), "frame-ancestors http://127.0.0.1 http://localhost") {
		t.Fatal("embedded recovery blocked")
	}
}

// Playwright reuses these handler responses for checks that need a browser.
func TestConnectionPageResponses(t *testing.T) {
	h, err := NewInteractiveHandler("http://127.0.0.1:1", "http://127.0.0.1:1", "test-secret")
	if err != nil {
		t.Fatal(err)
	}
	type response struct {
		Status  int               `json:"status"`
		Headers map[string]string `json:"headers"`
		Body    string            `json:"body"`
	}
	responses := map[string]response{}
	for _, tc := range []struct {
		key, host, path, dest string
		status                int
	}{
		{"preview", "preview-review.localhost", "/connect", "document", 200},
		{"worker", "ws-0123456789abcdef0123456789abcdef.localhost", "/connect", "document", 200},
		{"embedded", "preview-review.localhost", "/connect", "iframe", 200},
		{"script", "preview-review.localhost", "/connect.js", "script", 200},
		{"style", "preview-review.localhost", "/_workbench/connection.css", "style", 200},
	} {
		req := httptest.NewRequest("GET", "http://"+tc.host+":5191"+tc.path, nil)
		req.Header.Set("Sec-Fetch-Dest", tc.dest)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != tc.status || w.Body.Len() == 0 {
			t.Fatalf("%s: empty or unavailable response (%d)", tc.key, w.Code)
		}
		headers := map[string]string{}
		for key := range w.Header() {
			headers[key] = w.Header().Get(key)
		}
		responses[tc.key] = response{w.Code, headers, w.Body.String()}
	}
	if path := os.Getenv("TEST_CONNECTION_PAGE_RESPONSES"); path != "" {
		data, err := json.Marshal(responses)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
}
