package docker

import (
	"agent-workbench/internal/shared"
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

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
}
