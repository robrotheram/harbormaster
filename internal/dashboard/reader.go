package dashboard

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"agent-workbench/internal/dashboard/reader"
)

const readerType = "application/vnd.harbor.reader.v1+json"

// Negotiate only on the existing read allowlist. Every request, even a
// conditional one, goes through control-plane authorization before a 304.
func serveReader(w http.ResponseWriter, r *http.Request, client *http.Client, origin, token string) {
	w.Header().Add("Vary", "Accept")
	timeout := 12 * time.Second
	if strings.HasSuffix(r.URL.Path, "/analysis/datasets") {
		// Resolving the dataset inventory can start a cold Project Agent.
		timeout = 100 * time.Second
		long := *client
		long.Timeout = timeout
		client = &long
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	path := strings.TrimPrefix(r.URL.Path, "/ui-api")
	body, status := readAuthorized(ctx, client, origin, token, path, r.URL.RawQuery, r.Header.Get("X-Workbench-Subscription-User"))
	if status != 200 {
		writeError(w, status, "READER_UNAVAILABLE")
		return
	}
	var room *readerRoom
	if bytes.Contains(body, []byte("harbormaster-diagram")) && (path == "/board" || strings.HasSuffix(path, "/content")) {
		project := r.URL.Query().Get("project_id")
		if path != "/board" {
			project = strings.Split(path, "/")[2]
		}
		raw, code := readAuthorized(ctx, client, origin, token, "/projects/"+project+"/design-room", "", r.Header.Get("X-Workbench-Subscription-User"))
		if code != 200 {
			writeError(w, code, "READER_UNAVAILABLE")
			return
		}
		room = &readerRoom{}
		if json.Unmarshal(raw, room) != nil || room.Project != project {
			writeError(w, 502, "INVALID_DESIGN_ROOM")
			return
		}
	}
	// Include the source and referenced whiteboards, never the credential.
	hash := sha256.New()
	fmt.Fprintln(hash, reader.Version(), r.URL.RequestURI())
	if room != nil {
		_ = json.NewEncoder(hash).Encode(room)
	}
	hash.Write(body)
	tag := fmt.Sprintf(`"%x"`, hash.Sum(nil))
	w.Header().Set("ETag", tag)
	w.Header().Set("Cache-Control", "private, no-cache")
	if r.Header.Get("If-None-Match") == tag {
		w.WriteHeader(304)
		return
	}
	result, err := prepareRead(ctx, path, body, room)
	if err != nil || ctx.Err() != nil {
		writeError(w, 502, "READER_UNAVAILABLE")
		return
	}
	data, err := json.Marshal(result)
	if err != nil || len(data) > 16<<20 {
		writeError(w, 413, "READER_TOO_LARGE")
		return
	}
	w.Header().Set("Content-Type", readerType)
	_, _ = w.Write(data)
}

func readAuthorized(ctx context.Context, client *http.Client, origin, token, path, query, user string) ([]byte, int) {
	req, err := http.NewRequestWithContext(ctx, "GET", origin+"/v1"+path, nil)
	if err != nil {
		return nil, 503
	}
	req.URL.RawQuery = query
	req.Header.Set("Authorization", "Bearer "+token)
	if user != "" {
		req.Header.Set("X-Workbench-Subscription-User", user)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, 503
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		if resp.StatusCode >= 400 {
			return nil, resp.StatusCode
		}
		return nil, 502
	}
	limit := int64(16 << 20)
	if strings.HasSuffix(path, "/content") {
		limit = 1 << 20
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return nil, 502
	}
	if int64(len(data)) > limit {
		return nil, 413
	}
	return data, 200
}

// Project only the fields used by the reader. Worker instructions, conversation
// history and unrelated control-plane fields must not enter a disk cache.
type readerList[T any] struct {
	Items []T    `json:"items"`
	Next  string `json:"next,omitempty"`
}
type readerProject struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	Created      string `json:"created_at,omitempty"`
	Repositories []struct {
		Name string `json:"name"`
	} `json:"repositories,omitempty"`
}
type readerFile struct {
	Size    int64  `json:"size"`
	Path    string `json:"path"`
	Version string `json:"version"`
}
type readerTicket struct {
	Execution           string            `json:"execution_state,omitempty"`
	Attention           bool              `json:"attention,omitempty"`
	Dirty               bool              `json:"dirty,omitempty"`
	ArchivedFrom        string            `json:"archived_from,omitempty"`
	RequireDependencies bool              `json:"require_dependencies,omitempty"`
	Modes               map[string]string `json:"dependency_modes,omitempty"`
	ID                  string            `json:"id"`
	Project             string            `json:"project_id"`
	Title               string            `json:"title"`
	Description         string            `json:"description"`
	Number              int               `json:"number"`
	Stage               string            `json:"stage"`
	Owner               string            `json:"owner"`
	Priority            string            `json:"priority"`
	Dependencies        []string          `json:"dependencies"`
	Source              *struct {
		Title      string `json:"title"`
		URL        string `json:"url,omitempty"`
		Repository string `json:"repository,omitempty"`
		Number     int    `json:"number,omitempty"`
		State      string `json:"state,omitempty"`
		Synced     string `json:"synced_at,omitempty"`
	} `json:"source,omitempty"`
	Work struct {
		Kind      string   `json:"kind"`
		State     string   `json:"state,omitempty"`
		Created   string   `json:"created_at,omitempty"`
		Model     string   `json:"model,omitempty"`
		Provider  string   `json:"provider,omitempty"`
		Artifacts []string `json:"artifact_paths,omitempty"`
		Updated   string   `json:"updated_at,omitempty"`
	} `json:"work"`
	Reader *reader.Document `json:"reader,omitempty"`
}
type readerDiagram struct {
	ID     string           `json:"id"`
	Title  string           `json:"title"`
	Source string           `json:"source,omitempty"`
	Reader *reader.Document `json:"reader,omitempty"`
}

type readerRoom struct {
	OverviewTitle string           `json:"overview_title,omitempty"`
	Project       string           `json:"project_id"`
	Report        string           `json:"report"`
	Source        string           `json:"source,omitempty"`
	Reader        *reader.Document `json:"reader,omitempty"`
	Diagrams      []readerDiagram  `json:"diagrams"`
}

func (r *readerRoom) views() map[string]string {
	if r == nil {
		return nil
	}
	m := make(map[string]string)
	if r.OverviewTitle != "" {
		m[r.Project+"/overview"] = r.Source
	}
	for _, v := range r.Diagrams {
		m[r.Project+"/"+v.ID] = v.Source
	}
	return m
}

func prepareRead(ctx context.Context, path string, raw []byte, room *readerRoom) (any, error) {
	b := reader.NewBatch(ctx)
	switch {
	case strings.HasSuffix(path, "/build-spaces"):
		var list readerList[readerSpace]
		err := json.Unmarshal(raw, &list)
		return list, err
	case path == "/workspaces":
		var list readerList[readerWorkspace]
		err := json.Unmarshal(raw, &list)
		return list, err
	case strings.HasSuffix(path, "/analysis/datasets"):
		var list readerList[readerDataset]
		err := json.Unmarshal(raw, &list)
		return list, err
	case path == "/projects":
		var list readerList[readerProject]
		err := json.Unmarshal(raw, &list)
		return list, err
	case strings.HasSuffix(path, "/files"):
		var list readerList[readerFile]
		err := json.Unmarshal(raw, &list)
		return list, err
	case path == "/board":
		var list readerList[readerTicket]
		if err := json.Unmarshal(raw, &list); err != nil {
			return nil, err
		}
		views := room.views()
		for i := range list.Items {
			row := &list.Items[i]
			doc := b.Prepare(row.Description, views)
			row.Reader = nil
			if len(doc.Images) > 0 {
				row.Reader = &doc
			}
		}
		return list, nil
	case strings.HasSuffix(path, "/design-room"):
		var design readerRoom
		if err := json.Unmarshal(raw, &design); err != nil {
			return nil, err
		}
		doc := b.Prepare(design.Report, design.views())
		design.Reader = &doc
		if design.OverviewTitle != "" && strings.TrimSpace(design.Source) != "" {
			design.Diagrams = append([]readerDiagram{{ID: "overview", Title: design.OverviewTitle, Source: design.Source}}, design.Diagrams...)
		}
		design.Report, design.Source, design.OverviewTitle = "", "", ""
		for i := range design.Diagrams {
			item := &design.Diagrams[i]
			rendered := b.Diagram(item.Source)
			item.Reader = &rendered
			item.Source = ""
		}
		return design, nil
	case strings.HasSuffix(path, "/content"):
		if !utf8.Valid(raw) || bytes.ContainsRune(raw, 0) {
			return reader.Preview(raw), nil
		}
		doc := b.Prepare(string(raw), room.views())
		if len(doc.Images) > 0 {
			doc.Source = string(raw)
		}
		return doc, nil
	}
	return nil, errors.New("unsupported reader data")
}
