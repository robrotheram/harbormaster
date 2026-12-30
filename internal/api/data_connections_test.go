package api

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"agent-workbench/internal/store"
)

func TestPersonalConnectionPrivacy(t *testing.T) {
	s, rt := setup(t)
	s.cfg.CredentialKeys = CredentialKeys{Active: "first", Keys: map[string]string{"first": strings.Repeat("a", 32), "second": strings.Repeat("b", 32)}}
	const alice, bob = "alice@example.com", "bob@example.com"
	addProjectMembers(t, s, "default", alice, bob)
	const root = "/v1/projects/default/analysis/"
	const path = root + "sources"
	const secret = "postgresql://reader:never-return-this@db.example.com/sales"
	save := func(owner, id, uri string, want int) store.DataConnection {
		body, _ := json.Marshal(map[string]any{"id": id, "name": "Reports", "kind": "postgresql", "connection": map[string]string{"url": uri}})
		res := humanRequest(t, s, owner, "POST", path, string(body))
		checkStatus(t, res, want)
		if strings.Contains(res.Body.String(), "never-return") || strings.Contains(res.Body.String(), "db.example") || strings.Contains(res.Body.String(), "credential") {
			t.Fatal("credential in response")
		}
		var row store.DataConnection
		if want < 300 {
			decodeResponse(t, res, &row)
		}
		return row
	}
	save(alice, "", secret+"?sslkey=/tmp/key", 400)
	c := save(alice, "", secret, 201)
	if c.ID == "" {
		t.Fatal("missing id")
	}
	var owner, ciphertext string
	if err := s.Store.DB.QueryRow("SELECT owner,credential FROM data_connections WHERE id=$1", c.ID).Scan(&owner, &ciphertext); err != nil || !strings.HasPrefix(ciphertext, "first:") || strings.Contains(ciphertext, "never-return") {
		t.Fatal("credential not encrypted", err)
	}
	list := humanRequest(t, s, alice, "GET", path, "")
	checkStatus(t, list, 200)
	if !strings.Contains(list.Body.String(), c.ID) || !strings.Contains(list.Body.String(), `"personal":true`) || strings.Contains(list.Body.String(), "never-return") || strings.Contains(list.Body.String(), "db.example") {
		t.Fatal("incorrect metadata")
	}
	if strings.Contains(humanRequest(t, s, bob, "GET", path, "").Body.String(), c.ID) {
		t.Fatal("other member saw private connection")
	}
	save(bob, c.ID, secret, 404)
	del := fmt.Sprintf(`{"id":%q}`, c.ID)
	checkStatus(t, humanRequest(t, s, bob, "POST", path+"/delete", del), 404)
	req := fmt.Sprintf(`{"source":%q,"target":{}}`, c.ID)
	checkStatus(t, humanRequest(t, s, bob, "POST", root+"import", req), 404)
	checkStatus(t, request(t, s, "POST", root+"import", req), 403)
	checkStatus(t, humanRequest(t, s, alice, "POST", root+"import", req), 400)
	s.cfg.CredentialKeys.Active = "second"
	save(alice, c.ID, strings.Replace(secret, "never-return-this", "never-return-either", 1), 200)
	row, err := s.Store.DataConnection(t.Context(), "default", owner, c.ID)
	if err != nil || !strings.HasPrefix(row.Credential, "second:") {
		t.Fatal("replacement failed")
	}
	other := save(alice, "", secret, 201)
	if _, err := s.Store.DB.Exec("UPDATE data_connections SET credential=$1 WHERE id=$2", ciphertext, other.ID); err != nil {
		t.Fatal(err)
	}
	checkStatus(t, humanRequest(t, s, alice, "POST", root+"import", strings.Replace(req, c.ID, other.ID, 1)), 503)
	checkStatus(t, humanRequest(t, s, alice, "POST", path+"/delete", del), 200)
	checkStatus(t, humanRequest(t, s, alice, "POST", root+"import", req), 404)
	if rt.starts != 0 {
		t.Fatal("connection management started a worker")
	}
}

func TestEditS3Connection(t *testing.T) {
	s, _ := setup(t)
	s.cfg.CredentialKeys = CredentialKeys{Active: "test", Keys: map[string]string{"test": strings.Repeat("a", 32)}}
	const alice, bob = "alice@example.com", "bob@example.com"
	addProjectMembers(t, s, "default", alice, bob)
	const path = "/v1/projects/default/analysis/sources"
	res := humanRequest(t, s, alice, "POST", path, `{"name":"Weather","kind":"s3","connection":{"bucket":"weather","region":"us-east-1","access_key":"private-id","secret_key":"private-secret","session_token":"private-token"}}`)
	checkStatus(t, res, 201)
	var c store.DataConnection
	decodeResponse(t, res, &c)
	var owner string
	if err := s.Store.DB.QueryRow("SELECT owner FROM data_connections WHERE id=$1", c.ID).Scan(&owner); err != nil {
		t.Fatal(err)
	}
	if err := s.Store.LinkDataset(t.Context(), "default", owner, "dataset_daily", c.ID); err != nil {
		t.Fatal(err)
	}
	read := fmt.Sprintf(`{"source":%q,"key":"weather.csv"}`, c.ID)
	checkStatus(t, humanRequest(t, s, bob, "POST", "/v1/projects/default/analysis/s3-read", read), 404)
	edit := path + "?edit=" + c.ID
	checkStatus(t, humanRequest(t, s, bob, "GET", edit, ""), 404)
	update := fmt.Sprintf(`{"id":%q,"name":"Daily","kind":"s3","keep_credentials":true,"connection":{"bucket":"weather","region":"us-east-1"}}`, c.ID)
	checkStatus(t, humanRequest(t, s, alice, "POST", path, strings.Replace(update, "weather", "other", 1)), 400)
	checkStatus(t, humanRequest(t, s, alice, "POST", path, update), 200)
	res = humanRequest(t, s, alice, "GET", edit, "")
	checkStatus(t, res, 200)
	if strings.Contains(res.Body.String(), "private-") || !strings.Contains(res.Body.String(), `"bucket":"weather"`) {
		t.Fatal("unsafe edit response")
	}
	for _, who := range []string{alice, bob} {
		res = humanRequest(t, s, who, "GET", path, "")
		if strings.Contains(res.Body.String(), "dataset_daily") != (who == alice) {
			t.Fatal("incorrect link visibility")
		}
	}
	checkStatus(t, humanRequest(t, s, alice, "POST", path+"/delete", fmt.Sprintf(`{"id":%q}`, c.ID)), 200)
	if strings.Contains(humanRequest(t, s, alice, "GET", path, "").Body.String(), "dataset_daily") {
		t.Fatal("stale link")
	}
}

func TestPublicBucketDataset(t *testing.T) {
	s, rt := setup(t)
	rt.projectDir = t.TempDir()
	s.cfg.CredentialKeys = CredentialKeys{Active: "test", Keys: map[string]string{"test": strings.Repeat("a", 32)}}
	const alice, bob = "alice@example.com", "bob@example.com"
	addProjectMembers(t, s, "default", alice, bob)
	const base = "/v1/projects/default/analysis/"
	save := func(credentials string) string {
		res := humanRequest(t, s, alice, "POST", base+"sources", `{"name":"Private label","kind":"s3","connection":{"bucket":"noaa-goes19","region":"us-east-1",`+credentials+`}}`)
		checkStatus(t, res, 201)
		var row store.DataConnection
		decodeResponse(t, res, &row)
		return row.ID
	}
	public := save(`"anonymous":true`)
	private := save(`"access_key":"id","secret_key":"secret"`)
	const ref = `{"bucket":"noaa-goes19","region":"us-east-1","url":"","path_style":false}`
	body := fmt.Sprintf(`{"source":%q,"bucket":%s}`, public, ref)
	checkStatus(t, humanRequest(t, s, bob, "POST", base+"import", body), 404)
	for _, bad := range []string{strings.Replace(body, public, private, 1), strings.Replace(body, "goes19", "goes18", 1), strings.Replace(body, `"source"`, `"target":{},"source"`, 1)} {
		checkStatus(t, humanRequest(t, s, alice, "POST", base+"import", bad), 400)
	}
	if rt.starts != 0 {
		t.Fatal("allocated worker for invalid bucket")
	}
	res := humanRequest(t, s, alice, "POST", base+"import", body)
	checkStatus(t, res, 201)
	var dataset struct {
		ID     string          `json:"dataset_id"`
		Format string          `json:"format"`
		S3     json.RawMessage `json:"s3"`
	}
	decodeResponse(t, res, &dataset)
	if dataset.Format != "s3" || string(dataset.S3) != ref || dataset.ID == "" {
		t.Fatal(res.Body)
	}
	checkStatus(t, humanRequest(t, s, alice, "POST", base+"sources/delete", fmt.Sprintf(`{"id":%q}`, public)), 200)
	path := base + "datasets/" + dataset.ID
	for _, endpoint := range []string{base + "datasets", path + "/schema"} {
		res = humanRequest(t, s, bob, "GET", endpoint, "")
		checkStatus(t, res, 200)
		if !strings.Contains(res.Body.String(), ref) || strings.Contains(res.Body.String(), public) || strings.Contains(res.Body.String(), "Private label") {
			t.Fatal(res.Body)
		}
	}
	res = humanRequest(t, s, bob, "POST", path+"/preview", "{}")
	checkStatus(t, res, 422)
	if !strings.Contains(res.Body.String(), "ANALYSIS_NOT_TABULAR") {
		t.Fatal(res.Body)
	}
	checkStatus(t, humanRequest(t, s, alice, "POST", path+"/delete", "{}"), 200)
	checkStatus(t, humanRequest(t, s, bob, "GET", path+"/schema", ""), 404)
}
