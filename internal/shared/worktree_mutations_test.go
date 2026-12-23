package shared

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestWorktreeFileMutationContract(t *testing.T) {
	t.Parallel()
	digest := strings.Repeat("a", 64)
	for _, action := range []string{"create", "edit", "delete"} {
		req := WorktreeReviewRequest{Action: action, Attempt: "attempt_example", Path: "web/src/main.go"}
		if action != "create" {
			req.Version = digest
		}
		in := ProjectBrowseRequest{Checkout: "work_example", Action: "repository", Query: RepositoryQuery{Review: &req}}
		if !req.FileMutation() || !in.Valid() || in.ReadOnly() {
			t.Fatalf("%s should be a valid write", action)
		}
		in.Query.Repository = "web"
		if in.Valid() {
			t.Fatalf("%s accepted an explicit repository", action)
		}
		in.Query.Repository = ""
		in.Checkout = "main"
		if in.Valid() {
			t.Fatalf("%s accepted Main", action)
		}
		for _, path := range []string{"", "../main", "a/../b", "a/.git/config", "work-requests", "web/work-requests/secret", "web/.env", "a\x00b", "file\xff"} {
			invalid := req
			invalid.Path = path
			if invalid.Valid() {
				t.Errorf("%s accepted %q", action, path)
			}
		}
		for _, version := range []string{"", digest, strings.ToUpper(digest), "abcd"} {
			invalid := req
			invalid.Version = version
			if version != req.Version && invalid.Valid() {
				t.Errorf("%s accepted version %q", action, version)
			}
		}
		invalid := req
		invalid.Attempt = ""
		if invalid.Valid() {
			t.Errorf("%s accepted missing attempt", action)
		}
		for _, message := range []string{"\x00", "\xff", strings.Repeat("<", WorktreeEditLimit+1)} {
			invalid := req
			invalid.Message = message
			if invalid.Valid() {
				t.Errorf("%s accepted invalid content", action)
			}
		}
		req.Message = strings.Repeat("<", WorktreeEditLimit)
		if req.Valid() != (action != "delete") {
			t.Errorf("unexpected validation of %s with 1 MiB content", action)
		}
	}
}

func TestWorktreeFileMutationJSON(t *testing.T) {
	t.Parallel()
	for _, action := range []string{"create", "edit", "delete"} {
		base := `{"action":"` + action + `","attempt":"attempt_1","path":"file.txt"`
		if action != "create" {
			base += `,"version":"` + strings.Repeat("b", 64) + `"`
		}
		for _, message := range []string{"", `,"message":""`, `,"message":"new"`, ",\"message\":\"\xff\""} {
			var req WorktreeReviewRequest
			got := json.Unmarshal([]byte(base+message+"}"), &req) == nil && req.Valid()
			want := message == `,"message":""` || action == "delete" && message == "" || action != "delete" && message == `,"message":"new"`
			if got != want {
				t.Errorf("%s with field %q: valid %t, want %t", action, message, got, want)
			}
		}
	}
}
