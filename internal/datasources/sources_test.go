package datasources

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCatalogValidation(t *testing.T) {
	const valid = `{"project":"demo","id":"logs","name":"Logs","kind":"elasticsearch","url":"https://search","index":"events","fields":["amount"]}`
	for _, bad := range []string{valid + "," + valid, strings.Replace(valid, "https", "http", 1), strings.Replace(valid, "events", "../users", 1), strings.Replace(valid, "amount", "*", 1), strings.Replace(valid, "amount", `a","A`, 1), strings.Replace(valid, "fields", "unknown", 1)} {
		if _, err := parse(strings.NewReader("[" + bad + "]")); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
	c, err := parse(strings.NewReader("[" + valid + "]"))
	if err != nil || c.Resolve("other", "logs") != nil || c.Resolve("demo", "logs") == nil {
		t.Fatal("project scope", err)
	}
	c.slots <- struct{}{}
	c.slots <- struct{}{}
	if err := c.Resolve("demo", "logs")(t.Context(), func(string, io.Reader) { t.Fatal("unexpected upload") }); !errors.Is(err, ErrBusy) {
		t.Fatal(err)
	}
}

func TestSearch(t *testing.T) {
	const complete = `{"hits":{"total":{"value":1,"relation":"eq"},"hits":[{"_source":{"amount":9007199254740993,"name":"a,b","extra":"private","tags":[1,2]}}]}}`
	for _, tc := range []struct {
		body string
		want error
	}{
		{complete, nil},
		{`{"timed_out":true,` + complete[1:], errIncomplete},
		{`{"_shards":{"failed":1},` + complete[1:], errIncomplete},
		{strings.Replace(complete, "value\":1", "value\":2", 1), errIncomplete},
		{strings.Replace(complete, "value\":1", "value\":10001", 1), ErrLimit},
		{`{"hits":{"total":{"value":0,"relation":"eq"},"hits":[]}}`, ErrEmpty},
	} {
		server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body struct {
				Query  map[string]any
				Fields []string `json:"_source"`
				Size   int
			}
			if r.Method != "POST" || r.URL.Path != "/events/_search" || r.Header.Get("Authorization") != "ApiKey test" || json.NewDecoder(r.Body).Decode(&body) != nil || body.Size != maxRows || len(body.Fields) != 4 || body.Query["match_all"] == nil {
				t.Error("invalid search request")
			}
			fmt.Fprint(w, tc.body)
		}))
		s := source{URL: server.URL, Index: "events", APIKey: "test", Fields: []string{"amount", "name", "tags", "missing"}, Query: map[string]any{"match_all": map[string]any{}}}
		data, err := s.search(t.Context(), server.Client().Transport)
		server.Close()
		if !errors.Is(err, tc.want) {
			t.Fatalf("got %v want %v", err, tc.want)
		}
		if err == nil && string(data) != "amount,name,tags,missing\n9007199254740993,\"a,b\",\"[1,2]\",\n" {
			t.Fatalf("unexpected CSV %q", data)
		}
		if err != nil && data != nil {
			t.Fatal("partial snapshot")
		}
	}
}

func TestSnapshotLimits(t *testing.T) {
	b := snapshot{rows: maxRows}
	if err := b.add([]string{""}); err != nil || b.String() != "\"\"\n" {
		t.Fatal("empty row lost", err)
	}
	if err := b.add([]string{"x"}); err != ErrLimit {
		t.Fatal(err)
	}
	b = snapshot{}
	if err := b.add([]string{strings.Repeat("x", maxBytes+1)}); err != ErrLimit {
		t.Fatal(err)
	}
}
