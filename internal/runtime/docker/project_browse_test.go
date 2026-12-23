package docker

import (
	"agent-workbench/internal/shared"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestProjectFileExec(t *testing.T) {
	t.Parallel()
	payload := strings.Repeat("x", 160<<10)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var start struct{ Tty, Detach bool }
		if r.Header.Get("Upgrade") != "tcp" || json.NewDecoder(r.Body).Decode(&start) != nil || start.Tty || start.Detach {
			t.Error("file exec must upgrade without a TTY")
			return
		}
		conn, stream, err := w.(http.Hijacker).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		io.WriteString(conn, "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n")
		got := make([]byte, len(payload))
		if _, err := io.ReadFull(stream, got); err != nil || string(got) != payload {
			t.Error("file exec stdin was truncated", err)
			return
		}
		for _, chunk := range []string{`{"status":409,`, `"body":{"code":"WORKTREE_REVIEW_CHANGED"}}`} {
			header := [8]byte{1}
			binary.BigEndian.PutUint32(header[4:], uint32(len(chunk)))
			if r.URL.Path == "/oversize" {
				binary.BigEndian.PutUint32(header[4:], 8193)
			}
			conn.Write(header[:])
			io.WriteString(conn, chunk)
		}
	}))
	defer server.Close()
	client := server.Client()
	client.Timeout = 5 * time.Second
	d := Docker{HTTP: client}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	output, err := d.projectFileExec(ctx, server.URL, []byte(payload))
	if err != nil {
		t.Fatal(err)
	}
	status, body, err := decodeProjectResult(output)
	if err != nil || status != 409 || !strings.Contains(string(body), "WORKTREE_REVIEW_CHANGED") {
		t.Fatal(status, string(body), err)
	}
	if _, err := d.projectFileExec(ctx, server.URL+"/oversize", []byte(payload)); err == nil {
		t.Fatal("accepted an oversized Docker frame")
	}
}

// Opt in with a built workspace image. The check owns a new uniquely named
// volume and exercises the same reader used before the first worker starts.
func TestLiveProjectVolumeReader(t *testing.T) {
	image := os.Getenv("HARBORMASTER_READER_TEST_IMAGE")
	if image == "" {
		t.Skip("set HARBORMASTER_READER_TEST_IMAGE for the live Docker check")
	}
	d := NewDocker("/var/run/docker.sock")
	c := Controller{Docker: d, cfg: ControllerConfig{Deployment: "reader-test", Image: image}}
	project := shared.NewID("prj_")
	volume, err := c.projectVolume(t.Context(), project)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := d.call(ctx, "DELETE", "/volumes/"+volume, nil, nil); err != nil {
			t.Error(err)
		}
	})
	in := shared.ProjectBrowseRequest{Checkout: "main", Repositories: []shared.ProjectRepository{{Name: "api"}, {Name: "web"}}, Action: "repository"}
	for _, r := range in.Repositories {
		in.Query = shared.RepositoryQuery{Repository: r.Name}
		status, data, err := c.readProjectVolume(t.Context(), project, in)
		if err != nil || status != 200 {
			t.Fatal(status, string(data), err)
		}
		var v shared.RepositoryView
		if json.Unmarshal(data, &v) != nil || len(v.Commits) != 1 || v.Commits[0].Subject != "Initialize project" {
			t.Fatal(v)
		}
	}
	url := "https://example.org/team/web.git"
	in.Query.Remote = &url
	status, _, err := c.readProjectVolume(t.Context(), project, in)
	if err != nil || status != 200 {
		t.Fatal(status, err)
	}
	in.Query.Remote = nil
	status, data, err := c.readProjectVolume(t.Context(), project, in)
	if err != nil || status != 200 || !strings.Contains(string(data), url) {
		t.Fatal(status, string(data), err)
	}

	// Create a linked checkout on this test's private volume, just as a worker
	// would. Exercise the non-TTY stream with the largest escaped text payload.
	ctx, cancel := context.WithTimeout(t.Context(), 60*time.Second)
	defer cancel()
	var container struct{ ID string }
	if err := d.call(ctx, "POST", "/containers/create", map[string]any{
		"Image": image, "User": "10001:10001", "Entrypoint": []string{"/usr/bin/git"},
		"Cmd": []string{"-C", "/project/main", "worktree", "add", "--detach", "/project/worktrees/work_editor", "HEAD"},
		"HostConfig": map[string]any{
			"NetworkMode": "none",
			"Mounts":      []any{map[string]any{"Type": "volume", "Source": volume, "Target": "/project"}},
		},
	}, &container); err != nil {
		t.Fatal(err)
	}
	base := "/containers/" + container.ID
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := d.call(ctx, "DELETE", base+"?force=1", nil, nil); err != nil {
			t.Error(err)
		}
	})
	if err := d.call(ctx, "POST", base+"/start", nil, nil); err != nil {
		t.Fatal(err)
	}
	var result struct{ StatusCode int }
	if err := d.call(ctx, "POST", base+"/wait", nil, &result); err != nil || result.StatusCode != 0 {
		t.Fatal(result, err)
	}
	file := shared.WorktreeReviewRequest{Action: "create", Attempt: "attempt_1", Path: "nested/file.txt", Message: strings.Repeat("<", shared.WorktreeEditLimit)}
	in.Checkout, in.Query = "work_editor", shared.RepositoryQuery{Review: &file}
	mutate := func() string {
		t.Helper()
		status, data, err := c.readProjectVolume(ctx, project, in)
		var view shared.RepositoryView
		if err != nil || status != 200 || json.Unmarshal(data, &view) != nil || view.Review == nil {
			t.Fatalf("%s: %d %s %v", file.Action, status, data, err)
		}
		expected := file.Version
		if file.Action != "delete" {
			expected = fmt.Sprintf("%x", sha256.Sum256([]byte(file.Message)))
		}
		if view.Review.Version != expected {
			t.Fatalf("%s: incorrect digest", file.Action)
		}
		return expected
	}
	file.Version = mutate()
	file.Action, file.Message = "edit", "updated"
	file.Version = mutate()
	file.Action, file.Message = "delete", ""
	mutate()
	status, data, err = c.readProjectVolume(ctx, project, in)
	if err != nil || status != 409 || !strings.Contains(string(data), "WORKTREE_REVIEW_CHANGED") {
		t.Fatal(status, string(data), err)
	}
}
