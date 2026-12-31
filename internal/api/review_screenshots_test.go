package api

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"agent-workbench/internal/shared"
)

func TestReviewScreenshotsDeliveredAndRetried(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	project := domainProject(t, s, "screenshots")
	item := createWork(t, s, `{"project_id":"`+project.ID+`","instruction":"Review this UI","kind":"software","idempotency_key":"screenshots"}`, 201)
	root := "/v1/work-items/" + item.ID
	checkStatus(t, request(t, s, "POST", root+"/run", `{"project_id":"`+project.ID+`","idempotency_key":"run"}`), 202)
	item = waitWorkReview(t, s, project.ID, item.ID)
	var imageBytes bytes.Buffer
	if err := png.Encode(&imageBytes, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	shot := reviewScreenshot{Content: imageBytes.Bytes(), Note: "Fix the spacing"}
	payload := map[string]any{"project_id": project.ID, "instruction": "Please fix this", "expected_attempt_id": item.LatestAttemptID, "idempotency_key": "feedback", "screenshots": []reviewScreenshot{shot}}
	attached := shared.PromptFile{Name: "sample log.txt", Content: []byte("private log")}
	payload["attachments"] = []shared.PromptFile{attached}
	body, _ := json.Marshal(payload)
	var next shared.WorkAttempt
	for _, expected := range []int{202, 200} {
		got := request(t, s, "POST", root+"/continue", string(body))
		if got.Code != expected || json.Unmarshal(got.Body.Bytes(), &next) != nil {
			t.Fatal(got.Code, got.Body.String())
		}
	}
	files, err := filepath.Glob(filepath.Join(rt.base, item.WorkspaceID, "files", "work-requests", "*-screenshot-1.png"))
	if err != nil || len(files) != 1 {
		t.Fatal(files, err)
	}
	saved, err := os.ReadFile(files[0])
	if err != nil || !bytes.Equal(saved, shot.Content) {
		t.Fatal("screenshot bytes changed", err)
	}
	instruction, err := os.ReadFile(filepath.Join(rt.base, item.WorkspaceID, "files", next.SpecificationPath))
	if err != nil || !strings.Contains(string(instruction), filepath.Base(files[0])) || !strings.Contains(string(instruction), shot.Note) {
		t.Fatal("missing screenshot context", err)
	}
	target := strings.TrimSuffix(next.SpecificationPath, ".md") + "-file-1.txt"
	data, err := os.ReadFile(filepath.Join(rt.base, item.WorkspaceID, "files", target))
	if err != nil || !bytes.Equal(data, attached.Content) || !strings.Contains(string(instruction), target) || !strings.Contains(string(instruction), attached.Name) {
		t.Fatal("missing file attachment", err)
	}
	payload["attachments"] = []shared.PromptFile{{Name: attached.Name, Content: []byte("different")}}
	body, _ = json.Marshal(payload)
	checkStatus(t, request(t, s, "POST", root+"/continue", string(body)), 409)
	for _, bad := range [][]shared.PromptFile{{{Name: "../outside", Content: attached.Content}}, {{Name: "attached", Content: make([]byte, shared.HandoffLimit+1)}}, {attached, attached, attached, attached}} {
		payload["attachments"] = bad
		body, _ = json.Marshal(payload)
		checkStatus(t, request(t, s, "POST", root+"/continue", string(body)), 400)
	}
	delete(payload, "attachments")
	shot.Note = "changed"
	payload["screenshots"] = []reviewScreenshot{shot}
	body, _ = json.Marshal(payload)
	checkStatus(t, request(t, s, "POST", root+"/continue", string(body)), 409)

	item = waitWorkReview(t, s, project.ID, item.ID)
	payload["expected_attempt_id"] = item.LatestAttemptID
	payload["idempotency_key"] = "second-feedback"
	body, _ = json.Marshal(payload)
	var latest shared.WorkAttempt
	if got := request(t, s, "POST", root+"/continue", string(body)); got.Code != 202 || json.Unmarshal(got.Body.Bytes(), &latest) != nil {
		t.Fatal(got.Code, got.Body.String())
	}
	imageRequest := func(attempt, path string) *httptest.ResponseRecorder {
		t.Helper()
		body, _ := json.Marshal(map[string]string{"project_id": project.ID, "attempt_id": attempt, "path": path})
		return request(t, s, "POST", root+"/image", string(body))
	}
	historicalPath := "work-requests/" + filepath.Base(files[0])
	got := imageRequest(next.ID, historicalPath)
	var file shared.FileHandoff
	if got.Code != 200 || json.Unmarshal(got.Body.Bytes(), &file) != nil || !bytes.Equal(file.Content, saved) {
		t.Fatal("historical review image unavailable", got.Code, got.Body.String())
	}
	latestPath := strings.TrimSuffix(latest.SpecificationPath, ".md") + "-screenshot-1.png"
	for _, path := range []string{latestPath, "outputs/ordinary.png"} {
		if got := imageRequest(next.ID, path); got.Code != 404 || !strings.Contains(got.Body.String(), "OUTPUT_NOT_RETAINED") {
			t.Fatal("unrelated historical image accepted", got.Code, got.Body.String())
		}
	}
}

func TestReviewScreenshotsValidation(t *testing.T) {
	t.Parallel()
	var buf bytes.Buffer
	_ = png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 1, 1)))
	good := reviewScreenshot{Content: buf.Bytes(), Note: "note"}
	if !validReviewScreenshots([]reviewScreenshot{good}) {
		t.Fatal("valid image rejected")
	}
	for _, shots := range [][]reviewScreenshot{
		{{Content: []byte("<svg/>")}},
		{{Content: make([]byte, shared.HandoffLimit+1)}},
		{{Content: buf.Bytes(), Note: strings.Repeat("x", 2001)}},
		{good, good, good, good, good},
	} {
		if validReviewScreenshots(shots) {
			t.Fatal("invalid screenshots accepted")
		}
	}
}
