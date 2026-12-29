package datasources

import (
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const s3Source = `{"kind":"s3","id":"daily","name":"Daily","project":"demo","region":"us-east-1","bucket":"analytics","key":"exports/weekly sales.csv","access_key":"reader","secret_key":"secret","path_style":true}`
const snowSource = `{"kind":"snowflake","id":"monthly","project":"demo","name":"Monthly","url":"https://org-account.snowflakecomputing.com","token":"secret","warehouse":"WH","sql":"select amount from sales"}`

func TestSourceOptions(t *testing.T) {
	c, err := parse(strings.NewReader("[" + s3Source + "," + snowSource + "]"))
	if err != nil {
		t.Fatal(err)
	}
	public, _ := json.Marshal(c.List("demo"))
	if len(c.List("demo")) != 2 || strings.Contains(string(public), "secret") || strings.Contains(string(public), "sales") {
		t.Fatal("source metadata")
	}
	for _, bad := range []string{
		strings.Replace(s3Source, ".csv", ".exe", 1),
		strings.Replace(s3Source, "secret\"", "\"", 1),
		strings.Replace(s3Source, "{", `{"url":"http://example.org",`, 1),
		strings.Replace(snowSource, "https", "http", 1),
		strings.Replace(snowSource, "secret", "", 1),
		strings.Replace(snowSource, "{", `{"bucket":"other",`, 1),
	} {
		if _, err := parse(strings.NewReader("[" + bad + "]")); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
}

func TestS3Object(t *testing.T) {
	for _, tc := range []struct {
		size string
		want error
	}{{"6", nil}, {"0", ErrEmpty}, {"1073741825", ErrObjectLimit}} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != "GET" || r.URL.Path != "/analytics/exports/weekly sales.csv" || !strings.Contains(r.Header.Get("Authorization"), "Credential=reader/") {
				t.Error("unexpected S3 request")
			}
			w.Header().Set("Content-Length", tc.size)
			if tc.want == nil {
				io.WriteString(w, "id\n42\n")
			}
		}))
		raw := strings.Replace(s3Source, "{", fmt.Sprintf(`{"url":%q,"allow_http":true,`, server.URL), 1)
		c, err := parse(strings.NewReader("[" + raw + "]"))
		if err != nil {
			t.Fatal(err)
		}
		consumed := false
		err = c.Resolve("demo", "daily")(t.Context(), func(name string, r io.Reader) {
			consumed = true
			data, err := io.ReadAll(r)
			if err != nil || string(data) != "id\n42\n" || name != "daily.csv" {
				t.Error(name, string(data), err)
			}
		})
		server.Close()
		if err != tc.want || consumed != (tc.want == nil) {
			t.Fatalf("size %s got %v, consumed %v", tc.size, err, consumed)
		}
	}
}

func TestSnowflakePartitions(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer secret" {
			t.Error("missing token")
		}
		switch r.Method + " " + r.URL.RequestURI() {
		case "POST /api/v2/statements":
			var payload map[string]any
			if json.NewDecoder(r.Body).Decode(&payload) != nil || payload["statement"] != "select amount from sales" || payload["warehouse"] != "WH" {
				t.Error("statement")
			}
			w.WriteHeader(202)
			io.WriteString(w, `{"statementHandle":"abc-123","statementStatusUrl":"https://other.invalid/"}`)
		case "GET /api/v2/statements/abc-123":
			io.WriteString(w, `{"statementHandle":"abc-123","resultSetMetaData":{"numRows":3,"rowType":[{"name":"AMOUNT"}],"partitionInfo":[{"rowCount":1},{"rowCount":2}]},"data":[["42"]]}`)
		case "GET /api/v2/statements/abc-123?partition=1":
			w.Header().Set("Content-Encoding", "gzip")
			out := gzip.NewWriter(w)
			defer out.Close()
			io.WriteString(out, `{"data":[[null],["12,345"]]}`)
		default:
			t.Error("unexpected endpoint")
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	c, err := parse(strings.NewReader("[" + snowSource + "]"))
	if err != nil {
		t.Fatal(err)
	}
	s := c.sources[0]
	s.URL = server.URL
	data, err := s.snowflake(t.Context(), server.Client().Transport)
	if err != nil || string(data) != "AMOUNT\n42\n\"\"\n\"12,345\"\n" {
		t.Fatalf("%q %v", data, err)
	}
}

func TestSnowflakeRejectsIncompleteResults(t *testing.T) {
	for _, tc := range []struct {
		rows int
		want error
	}{{10001, ErrLimit}, {2, errIncomplete}, {0, ErrEmpty}} {
		server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			fmt.Fprintf(w, `{"statementHandle":"abc","resultSetMetaData":{"numRows":%d,"rowType":[{"name":"x"}],"partitionInfo":[{"rowCount":2}]},"data":[]}`, tc.rows)
		}))
		data, err := (source{URL: server.URL}).snowflake(t.Context(), server.Client().Transport)
		server.Close()
		if err != tc.want || data != nil {
			t.Error(tc.rows, err)
		}
	}
}

func TestS3Anonymous(t *testing.T) {
	for _, c := range []Connection{{AccessKey: "id"}, {SecretKey: "secret"}, {SessionToken: "token"}, {AccessKey: "id", SecretKey: "secret"}} {
		c.Anonymous, c.Region, c.Bucket = true, "us-east-1", "bucket"
		if c.Valid("s3") {
			t.Fatal("anonymous access must reject credentials")
		}
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" || r.Header.Get("X-Amz-Security-Token") != "" || r.URL.Query().Has("X-Amz-Signature") {
			t.Error("expected unsigned request")
		}
		io.WriteString(w, "id\n42\n")
	}))
	defer server.Close()
	raw := strings.Replace(s3Source, `"access_key":"reader","secret_key":"secret"`, fmt.Sprintf(`"anonymous":true,"url":%q,"allow_http":true`, server.URL), 1)
	c, err := parse(strings.NewReader("[" + raw + "]"))
	if err != nil {
		t.Fatal(err)
	}
	if err = c.Resolve("demo", "daily")(t.Context(), func(_ string, r io.Reader) { io.Copy(io.Discard, r) }); err != nil {
		t.Fatal(err)
	}
}
