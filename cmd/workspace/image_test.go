package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"os"
	"os/exec"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"agent-workbench/internal/runtime/protocol"
)

// Download into a disposable cache, then exercise the real worker offline.
func TestTaskImage(t *testing.T) {
	image := os.Getenv("HARBORMASTER_TASK_TEST_IMAGE")
	if image == "" {
		t.Skip("set HARBORMASTER_TASK_TEST_IMAGE for the live Docker check")
	}
	size, err := strconv.ParseInt(docker(t, "image", "inspect", "--format", "{{.Size}}", image), 10, 64)
	if err != nil || size >= 1_000_000_000 {
		t.Fatalf("expected an image below 1 GB, got %d bytes (%v)", size, err)
	}
	for _, provider := range []string{"codex", "claude"} {
		t.Run(provider, func(t *testing.T) { checkWorker(t, image, provider) })
	}
}

func docker(t *testing.T, args ...string) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "docker", args...)
	out, err := cmd.Output()
	if err != nil {
		if exit, ok := err.(*exec.ExitError); ok {
			t.Log(string(exit.Stderr))
		}
		t.Fatalf("docker %s: %v", args[0], err)
	}
	return strings.TrimSpace(string(out))
}

func startImage(t *testing.T, image string, options ...string) func(...string) string {
	t.Helper()
	secret := rand.Text()
	t.Setenv("WORKSPACE_TOKEN", protocol.WorkerCredentials(secret, "ws_test", "gen_test"))
	t.Setenv("WORKBENCH_WORKSPACE_GRANT", protocol.Grant(secret, "ws_test", "gen_test", "workspace"))
	args := []string{"run", "-d", "--rm", "--init", "--network", "none", "--read-only",
		"--cpus", "1", "--memory", "1g", "--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=64m",
		"--tmpfs", "/data:exec,uid=10001,gid=10001",
		"-e", "AGENT_HOME_ID=home_test", "-e", "AGENT_KIND=codex", "-e", "WORKSPACE_TOKEN"}
	args = append(args, options...)
	id := docker(t, append(args, image)...)
	t.Cleanup(func() { docker(t, "rm", "-f", id) })
	return func(args ...string) string {
		t.Helper()
		return docker(t, append([]string{"exec", "-e", "HOME=/data", "-e", "WORKBENCH_WORKSPACE_GRANT", "-w", "/data", id}, args...)...)
	}
}

func TestDevelopmentImage(t *testing.T) {
	image := os.Getenv("HARBORMASTER_DEV_TEST_IMAGE")
	if image == "" {
		t.Skip("set HARBORMASTER_DEV_TEST_IMAGE for the live Docker check")
	}
	run := startImage(t, image)
	for _, name := range []string{"codex", "codex-native", "claude", "t3"} {
		t.Log(run(name, "--version"))
	}
	run("/usr/local/bin/healthcheck")
	checkWorkerTools(t, run)
}

func checkWorker(t *testing.T, image, provider string) {
	volume := docker(t, "volume", "create")
	t.Cleanup(func() { docker(t, "volume", "rm", volume) })
	mount := volume + ":/opt/provider-cache"
	agent := "WORKSPACE_AGENT=" + provider
	docker(t, "run", "--rm", "--read-only", "--cap-drop", "ALL", "--memory", "512m",
		"-e", agent, "-v", mount, image, "install-provider")

	run := startImage(t, image, "-v", mount+":ro", "-e", agent)
	t.Log(run(provider, "--version"))
	run("python3", "-c", `
import os, pathlib, urllib.request
assert urllib.request.urlopen("http://127.0.0.1:8080/healthz", timeout=5).status == 200
assert os.statvfs("/opt/provider-cache").f_flag & os.ST_RDONLY
other = "claude" if os.environ["WORKSPACE_AGENT"] == "codex" else "codex"
assert not pathlib.Path("/usr/local/bin", other).exists()
`)
	checkWorkerTools(t, run)
}

func checkWorkerTools(t *testing.T, run func(...string) string) {
	t.Helper()
	t.Log(run("mise", "--version"))
	run("mise", "--locked", "ls", "--current", "--json")
	run("skills", "--version")
	run("/opt/workbench-analysis/bin/python", "-I", "-c", `
import duckdb
from pathlib import Path
Path("data.csv").write_text("x,y\n1,2\n3,4\n")
Path("request.json").write_text('{"limit":2}')
duckdb.sql("COPY (SELECT * FROM 'data.csv') TO 'data.parquet' (FORMAT PARQUET)")
`)
	for _, path := range []string{"data.csv", "data.parquet"} {
		var dataset struct {
			ID string `json:"dataset_id"`
		}
		if err := json.Unmarshal([]byte(run("workbench-analysis", "ingest", path)), &dataset); err != nil {
			t.Fatal(err)
		}
		var preview struct{ Rows [][]int }
		raw := run("workbench-analysis", "preview", dataset.ID, "request.json")
		if json.Unmarshal([]byte(raw), &preview) != nil || !reflect.DeepEqual(preview.Rows, [][]int{{1, 2}, {3, 4}}) {
			t.Fatal(raw)
		}
	}
	run("node", "-e", `
const fs = require("fs")
fs.writeFileSync("package.json", JSON.stringify({scripts:{start:"node /data/web.js"}}))
fs.writeFileSync("web.js", "require('http').createServer((req,res)=>res.end('ok')).listen(process.env.PORT,'127.0.0.1')")
`)
	run("npm", "install", "--offline", "--no-audit")
	run("workbench-preview", "start", "--port", "4173", "--command", "npm --prefix /data start")
	fetch := func(url string) string {
		return run("python3", "-c", `import sys, urllib.request; print(urllib.request.urlopen(sys.argv[1], timeout=5).read().decode())`, url)
	}
	if fetch("http://127.0.0.1:4173/") != "ok" {
		t.Fatal("web preview failed")
	}
	run("workbench-preview", "desktop")
	if !strings.Contains(fetch("http://127.0.0.1:6080/"), "<html") {
		t.Fatal("desktop viewer failed")
	}
	run("workbench-desktop", "run", "sh", "-c", "test -S $XDG_RUNTIME_DIR/$WAYLAND_DISPLAY && touch /data/launched")
	// Xwayland starts on the first connection. Require an X11 setup reply.
	run("python3", "-c", `
import os, socket, struct
from pathlib import Path
display = Path(f"/tmp/workbench-desktop-{os.getuid()}/wayland-0.x11").read_text().strip()
with socket.socket(socket.AF_UNIX) as client:
    client.settimeout(5)
    client.connect(f"/tmp/.X11-unix/X{int(display[1:])}")
    client.sendall(struct.pack("<BBHHHHH", ord("l"), 0, 11, 0, 0, 0, 0))
    assert client.recv(1) == b"\x01"
assert Path("launched").exists()
`)
	t.Log(run("sh", "-ec", `for pid in /proc/[0-9]*; do
        if [ "$(cat "$pid/comm" 2>/dev/null)" = Xwayland ]; then
            grep -E '^(Pss|Pss_Anon):' "$pid/smaps_rollup"
            exit 0
        fi
    done
    exit 1`))
}

// A replacement gets a fresh private disk and the same project volume.
func TestProjectDatasetImage(t *testing.T) {
	image := os.Getenv("HARBORMASTER_DATASET_TEST_IMAGE")
	if image == "" {
		t.Skip("set HARBORMASTER_DATASET_TEST_IMAGE for the live Docker check")
	}
	volume := docker(t, "volume", "create")
	t.Cleanup(func() { docker(t, "volume", "rm", volume) })
	worker := func(name string, check func(run func(...string) string)) {
		token := rand.Text()
		t.Setenv("WORKSPACE_TOKEN", protocol.WorkerCredentials(token, name, "gen_test"))
		t.Setenv("WORKBENCH_WORKSPACE_GRANT", protocol.Grant(token, name, "gen_test", "workspace"))
		id := docker(t, "run", "-d", "--init", "--network", "none", "--read-only", "--cap-drop", "ALL",
			"--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=64m", "--tmpfs", "/data:exec,uid=10001,gid=10001",
			"-v", volume+":/project", "-e", "PROJECT_FILES_DIR=/project", "-e", "WORKSPACE_ID="+name,
			"-e", "AGENT_HOME_ID=home_"+name, "-e", "AGENT_KIND=codex", "-e", "WORKSPACE_TOKEN", image)
		defer docker(t, "rm", "-f", id)
		run := func(args ...string) string {
			return docker(t, append([]string{"exec", "-e", "HOME=/data", "-e", "WORKBENCH_WORKSPACE_GRANT", "-w", "/data", id}, args...)...)
		}
		run("sh", "-ec", `for i in $(seq 1 50); do /usr/local/bin/healthcheck && exit 0; sleep 0.1; done; exit 1`)
		check(run)
	}
	var dataset struct {
		ID string `json:"dataset_id"`
	}
	var bucketID string
	worker("ws_first", func(run func(...string) string) {
		bucketID = run("/opt/workbench-analysis/bin/python", "-I", "-c", `
import json, os, urllib.request
req = urllib.request.Request("http://127.0.0.1:8080/v1/analysis/datasets/bucket",
    data=b'{"bucket":"noaa-goes19","region":"us-east-1"}',
    headers={"Authorization": "Bearer " + os.environ["WORKBENCH_WORKSPACE_GRANT"]})
with urllib.request.urlopen(req, timeout=5) as response:
    print(json.load(response)["dataset_id"])
`)
		run("sh", "-ec", `printf 'x,y\n1,2\n3,4\n' > source.csv`)
		if err := json.Unmarshal([]byte(run("workbench-analysis", "ingest", "source.csv")), &dataset); err != nil || dataset.ID == "" {
			t.Fatal("ingest failed", err)
		}
		run("workbench-analysis", "register-result", "source.csv")
	})
	worker("ws_replacement", func(run func(...string) string) {
		run("/opt/workbench-analysis/bin/python", "-I", "-c", `
import sys, netCDF4
from botocore import UNSIGNED
from workbench_s3 import open_bucket
client, bucket = open_bucket(sys.argv[1])
assert bucket == "noaa-goes19"
assert client.meta.region_name == "us-east-1"
assert client.meta.config.signature_version is UNSIGNED
`, bucketID)
		if path := run("workbench-analysis", "path", dataset.ID); path != "/project/datasets/"+dataset.ID+"/data.csv" {
			t.Fatal(path)
		}
		if list := run("workbench-analysis", "list"); !strings.Contains(list, dataset.ID) {
			t.Fatal(list)
		}
		run("sh", "-ec", `test ! -e source.csv && printf '{"limit":1}' > preview.json`)
		if page := run("workbench-analysis", "preview", dataset.ID, "preview.json"); !strings.Contains(page, "[1,2]") {
			t.Fatal(page)
		}
	})
}
