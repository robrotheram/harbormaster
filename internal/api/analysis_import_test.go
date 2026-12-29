package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"agent-workbench/internal/datasources"
)

func configureSources(t *testing.T, s *Server, config string) {
	t.Helper()
	file := filepath.Join(t.TempDir(), "sources.json")
	if err := os.WriteFile(file, []byte(config), 0600); err != nil {
		t.Fatal(err)
	}
	c, err := datasources.Load(file)
	if err != nil {
		t.Fatal(err)
	}
	s.cfg.DataSources = c
}

func TestProjectSourceAccess(t *testing.T) {
	s, rt := setup(t)
	configureSources(t, s, `[
 {"id":"sales","name":"Sales","project":"default","kind":"postgresql","url":"postgres://user:secret@localhost/sales","sql":"select 1"},
 {"id":"logs","name":"Logs","project":"other","kind":"elasticsearch","url":"https://search","index":"logs","fields":["message"],"api_key":"secret"}
 ]`)
	const base = "/v1/projects/default/analysis/"
	addProjectMembers(t, s, "default", "reader@example.com")
	list := humanRequest(t, s, "reader@example.com", "GET", base+"sources", "")
	checkStatus(t, list, 200)
	if strings.TrimSpace(list.Body.String()) != `{"items":[{"id":"sales","name":"Sales","kind":"postgresql"}]}` {
		t.Fatal("unexpected source metadata")
	}
	checkStatus(t, humanRequest(t, s, "outsider@example.com", "GET", base+"sources", ""), 404)
	checkStatus(t, humanRequest(t, s, "outsider@example.com", "POST", base+"import", `{"source":"sales"}`), 404)
	checkStatus(t, request(t, s, "POST", base+"import", `{"source":"logs"}`), 404)
	checkStatus(t, request(t, s, "POST", base+"import", `{"source":"sales","sql":"select 2"}`), 400)
	checkStatus(t, request(t, s, "POST", base+"import?project_id=other", `{"source":"sales"}`), 404)
	s.cfg.SharedWorkspaceID = "shared"
	checkStatus(t, request(t, s, "GET", base+"sources", ""), 409)
	if rt.starts != 0 {
		t.Fatal("allocated worker before valid import")
	}
}

// Use a disposable PostgreSQL database, an Elasticsearch sales index with
// one {"amount":42} document, or an S3 sales/weekly.parquet with the same row.
func TestLiveProjectImport(t *testing.T) {
	pg, es := os.Getenv("TEST_SOURCE_POSTGRES_URL"), os.Getenv("TEST_SOURCE_ELASTIC_URL")
	s3 := os.Getenv("TEST_SOURCE_S3_URL")
	if pg == "" && es == "" && s3 == "" {
		t.Skip("no live sources configured")
	}
	s, rt := setup(t)
	rt.projectDir = t.TempDir()
	s.Runtime = projectUploadRuntime{rt}
	const base = "/v1/projects/default/analysis/"
	for _, kind := range []string{"postgresql", "elasticsearch", "s3"} {
		config := map[string]any{"id": "sales", "name": "Sales", "project": "default", "kind": kind}
		if kind == "postgresql" {
			if pg == "" {
				continue
			}
			config["url"] = pg
			config["sql"] = "SELECT 42 AS amount WHERE current_setting('transaction_read_only') = 'on'"
		} else if kind == "s3" {
			if s3 == "" {
				continue
			}
			config["url"] = s3
			config["bucket"] = "sales"
			config["region"] = "us-east-1"
			config["key"] = "weekly.parquet"
			config["access_key"] = os.Getenv("TEST_SOURCE_S3_ACCESS_KEY")
			config["secret_key"] = os.Getenv("TEST_SOURCE_S3_SECRET_KEY")
			config["path_style"] = true
			config["allow_http"] = true
		} else {
			if es == "" {
				continue
			}
			config["url"] = es
			config["index"] = "sales"
			config["fields"] = []string{"amount"}
			config["api_key"] = os.Getenv("TEST_SOURCE_ELASTIC_KEY")
		}
		encoded, _ := json.Marshal([]any{config})
		configureSources(t, s, string(encoded))
		ingress := dashboardIngress(t, s)
		req := httptest.NewRequest("POST", "http://localhost/ui-api/projects/default/analysis/import?project_id=default", strings.NewReader(`{"source":"sales"}`))
		req.Header.Set("Origin", "http://localhost")
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Workbench-Request", "1")
		result := httptest.NewRecorder()
		ingress.ServeHTTP(result, req)
		checkStatus(t, result, 201)
		var saved struct {
			ID string `json:"dataset_id"`
		}
		if json.Unmarshal(result.Body.Bytes(), &saved) != nil || saved.ID == "" {
			t.Fatal(result.Body)
		}
		if kind == "s3" && !strings.Contains(result.Body.String(), "sales.parquet") {
			t.Fatal(result.Body)
		}
		preview := request(t, s, "POST", base+"datasets/"+saved.ID+"/preview", "{}")
		checkStatus(t, preview, 200)
		if !strings.Contains(preview.Body.String(), `"rows":[[42]]`) || strings.Contains(preview.Body.String(), "private") {
			t.Fatal(kind, preview.Body)
		}
		t.Log("imported and previewed", kind)
	}
}

func TestReadS3InPlace(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	addProjectMembers(t, s, "default", "reader@example.com")
	const path = "/v1/projects/default/analysis/s3-read"
	const size = "1099511627776"
	const tag = `"version"`
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/weather/london.parquet" || r.Header.Get("Authorization") == "" {
			t.Error("unexpected object or unsigned request")
			w.WriteHeader(403)
			return
		}
		w.Header().Set("ETag", tag)
		if r.Method == "HEAD" {
			w.Header().Set("Content-Length", size)
			return
		}
		if r.Header.Get("If-Match") != tag {
			t.Error("missing version pin")
		}
		switch r.Header.Get("Range") {
		case "bytes=1099511627772-1099511627775":
			w.Header().Set("Content-Range", "bytes 1099511627772-1099511627775/"+size)
			w.Header().Set("Content-Length", "4")
			w.WriteHeader(206)
			_, _ = w.Write([]byte("PAR1"))
		case "bytes=0-3":
			// A server ignoring Range must never trigger a full download.
			w.Header().Set("Content-Length", size)
			w.WriteHeader(200)
		default:
			t.Error("unexpected range", r.Header.Get("Range"))
		}
	}))
	defer upstream.Close()
	configureSources(t, s, fmt.Sprintf(`[{"id":"weather","name":"Weather","kind":"s3","project":"default","region":"us-east-1","bucket":"weather","key":"london.parquet","url":%q,"allow_http":true,"path_style":true,"access_key":"reader","secret_key":"secret"}]`, upstream.URL))
	read := func(body string, status int) string {
		t.Helper()
		res := humanRequest(t, s, "reader@example.com", "POST", path, body)
		checkStatus(t, res, status)
		if !strings.Contains(res.Header().Get("Cache-Control"), "no-store") {
			t.Fatal("cacheable S3 response")
		}
		return strings.TrimSpace(res.Body.String())
	}
	checkStatus(t, humanRequest(t, s, "outsider@example.com", "POST", path, `{"source":"weather"}`), 404)
	read(`{"source":"weather","key":"other.csv"}`, 404)
	read(`{"source":"weather","length":4}`, 400)
	read(`{"source":"weather","offset":-1,"length":4,"size":9,"etag":"\"version\""}`, 400)
	read(`{"source":"weather","length":8388609,"size":1099511627776,"etag":"\"version\""}`, 400)
	metadata := read(`{"source":"weather"}`, 200)
	var info datasources.ObjectInfo
	if json.Unmarshal([]byte(metadata), &info) != nil || info.Size != 1<<40 || info.Format != "parquet" || info.ETag != tag || strings.Contains(metadata, "secret") {
		t.Fatal(metadata)
	}
	const span = `{"source":"weather","length":4,"size":1099511627776,"etag":"\"version\"","offset":`
	if got := read(span+"1099511627772}", 200); got != "PAR1" {
		t.Fatal(got)
	}
	read(span+"1099511627774}", 400)
	read(span+"0}", 502)
	if rt.starts != 0 {
		t.Fatal("range query started a worker")
	}
}
