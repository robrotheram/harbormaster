package datasources

import (
	"encoding/json"
	"testing"
)

func TestPersonalConnectionRestrictions(t *testing.T) {
	for _, url := range []string{"postgres://localhost/db", "postgres://user:pass@127.0.0.1/db", "postgres://user:pass@db.example.com/db?host=/tmp", "postgres://user:pass@db.example.com/db?sslmode=disable", "postgres://user:pass@db.example.com/db?servicefile=/tmp", "postgres://db.example.org/db"} {
		if (Connection{URL: url}).Valid("postgresql") {
			t.Fatal("accepted invalid DSN")
		}
	}
	for _, tc := range []struct {
		kind, config string
		target       Target
	}{
		{"postgresql", `{"url":"postgres://user:pass@db.example.com/db?sslmode=require"}`, Target{SQL: "select 42"}},
		{"elasticsearch", `{"url":"https://logs.example.com","api_key":"key"}`, Target{Index: "events", Fields: []string{"message"}}},
		{"snowflake", `{"url":"https://demo.snowflakecomputing.com","token":"key","warehouse":"analytics"}`, Target{SQL: "select 42"}},
		{"s3", `{"region":"us-east-1","bucket":"noaa-gsod-pds","anonymous":true}`, Target{Key: "2024/03772099999.csv"}},
		{"s3", `{"region":"eu-west-1","bucket":"sales","access_key":"test","secret_key":"demo"}`, Target{Key: "a.parquet"}},
	} {
		var c Connection
		if json.Unmarshal([]byte(tc.config), &c) != nil || !c.Valid(tc.kind) {
			t.Fatal(tc.kind)
		}
		catalog := NewCatalog()
		desc := Description{Kind: tc.kind, ID: "personal", Personal: true}
		if _, err := catalog.Personal(desc, c, tc.target); err != nil {
			t.Fatal(tc.kind, err)
		}
		if _, err := catalog.Personal(desc, c, Target{}); err == nil {
			t.Fatal("missing target", tc.kind)
		}
	}
}
