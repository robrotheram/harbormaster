package analysis

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"agent-workbench/internal/shared"
)

const maxEntries = 128
const maxStorage = 4 << 30
const maxResponse = shared.AnalysisResponseLimit
const maxSchema = 64 << 10
const maxArtifact = 32 << 10
const maxQueuedQueries = 4

//go:embed engine.py
var duckDBProgram string

type Store struct {
	dir, datasetDir, token, python string
	uploads, artifacts             sync.Mutex
	querySlots, queryActive        chan struct{}
}

type Column struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

type Dataset struct {
	ID      string               `json:"dataset_id"`
	Name    string               `json:"name"`
	Format  string               `json:"format"`
	Size    int64                `json:"size_bytes"`
	SHA256  string               `json:"sha256"`
	Columns []Column             `json:"columns"`
	S3      *shared.PublicBucket `json:"s3,omitempty"`
}

func New(dataDir, token, python string) *Store {
	return NewWithProject(dataDir, "", token, python)
}

// Only input datasets belong to the project. Results, artifacts and DuckDB
// scratch files remain in the worker's private directory.
func NewWithProject(dataDir, projectDir, token, python string) *Store {
	var datasets string
	if projectDir != "" {
		datasets = filepath.Join(projectDir, "datasets")
	}
	return &Store{
		dir: filepath.Join(dataDir, "analysis"), datasetDir: datasets, token: token, python: python,
		querySlots: make(chan struct{}, maxQueuedQueries), queryActive: make(chan struct{}, 1),
	}
}

func (s *Store) Register(register func(string, http.HandlerFunc)) {
	register("GET /v1/analysis/datasets", s.list)
	register("POST "+shared.AnalysisBucketPath, s.addBucket)
	register("POST "+shared.AnalysisUploadPath, func(w http.ResponseWriter, r *http.Request) {
		s.upload(w, r, "dataset")
	})
	register("GET /v1/analysis/datasets/{dataset}/schema", s.schema)
	register("POST /v1/analysis/datasets/{dataset}/preview", s.previewDataset)
	register("POST /v1/analysis/datasets/{dataset}/delete", s.deleteDataset)
	register("GET /v1/analysis/artifacts/{artifact}", s.getArtifact)
	register("GET /v1/analysis/artifacts", s.listArtifacts)
	register("POST /v1/analysis/artifacts/{artifact}/data", s.artifactData)
	register("POST /v1/analysis/artifacts/{artifact}/delete", s.deleteArtifact)
	// The controller allowlist excludes local registration and result inspection.
	register("POST /v1/analysis/results/upload", func(w http.ResponseWriter, r *http.Request) {
		s.upload(w, r, "result")
	})
	register("GET /v1/analysis/results/{result}/schema", s.resultSchema)
	register("POST /v1/analysis/artifacts", s.createArtifact)
}

func (s *Store) open() (*os.Root, error) {
	return openDirectory(s.dir)
}

func (s *Store) openSource(kind string) (*os.Root, error) {
	if kind == "dataset" && s.datasetDir != "" {
		return openDirectory(s.datasetDir)
	}
	return s.open()
}

func openDirectory(location string) (*os.Root, error) {
	parent, err := os.OpenRoot(filepath.Dir(location))
	if err != nil {
		return nil, err
	}
	defer parent.Close()
	dir := filepath.Base(location)
	if err = parent.Mkdir(dir, 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	st, err := parent.Lstat(dir)
	if err != nil || !st.IsDir() {
		return nil, os.ErrInvalid
	}
	return parent.OpenRoot(dir)
}

func openRegular(root *os.Root, name string) (*os.File, error) {
	f, err := root.OpenFile(name, os.O_RDONLY|syscall.O_NONBLOCK|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, err
	}
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() || st.Sys().(*syscall.Stat_t).Nlink != 1 {
		f.Close()
		return nil, os.ErrInvalid
	}
	return f, nil
}

func readNamedJSON(root *os.Root, name string, maxSize int64, result any) error {
	f, err := openRegular(root, name)
	if err != nil {
		return err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, maxSize+1))
	if err != nil || int64(len(b)) > maxSize {
		return os.ErrInvalid
	}
	return json.Unmarshal(b, result)
}

func readDataset(root *os.Root, id, kind string) (Dataset, error) {
	var dataset Dataset
	if !shared.ValidID(id) || !strings.HasPrefix(id, kind+"_") {
		return dataset, os.ErrNotExist
	}
	entry, err := root.Lstat(id)
	if err != nil || !entry.IsDir() {
		return dataset, os.ErrNotExist
	}
	err = readNamedJSON(root, path.Join(id, "metadata.json"), maxSchema, &dataset)
	table := (dataset.Format == "csv" || dataset.Format == "parquet") && dataset.S3 == nil
	bucket := kind == "dataset" && dataset.Format == "s3" && dataset.S3 != nil
	if dataset.ID != id || (!table && !bucket) {
		return Dataset{}, os.ErrNotExist
	}
	return dataset, err
}

func (s *Store) datasetRecords(root *os.Root, cleanup bool) ([]Dataset, error) {
	dir, err := root.Open(".")
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	items := []Dataset{}
	for {
		names, err := dir.Readdirnames(64)
		for _, id := range names {
			kind, _, _ := strings.Cut(id, "_")
			if cleanup && strings.HasPrefix(id, ".upload_") {
				_ = root.RemoveAll(id)
			}
			if kind == "dataset" || kind == "result" {
				if dataset, err := readDataset(root, id, kind); err == nil {
					items = append(items, dataset)
				}
			}
			if len(items) > maxEntries {
				return nil, os.ErrInvalid
			}
		}
		if err == io.EOF {
			return items, nil
		}
		if err != nil {
			return nil, err
		}
	}
}

func (s *Store) list(w http.ResponseWriter, r *http.Request) {
	root, err := s.openSource("dataset")
	if err != nil {
		shared.Error(w, 503, "ANALYSIS_STORAGE_UNAVAILABLE")
		return
	}
	defer root.Close()
	records, err := s.datasetRecords(root, false)
	if err != nil {
		shared.Error(w, 503, "ANALYSIS_STORAGE_UNAVAILABLE")
		return
	}
	type summary struct {
		ID     string               `json:"dataset_id"`
		Name   string               `json:"name"`
		Format string               `json:"format"`
		Size   int64                `json:"size_bytes"`
		SHA256 string               `json:"sha256"`
		S3     *shared.PublicBucket `json:"s3,omitempty"`
	}
	items := []summary{}
	for _, item := range records {
		if strings.HasPrefix(item.ID, "dataset_") {
			items = append(items, summary{item.ID, item.Name, item.Format, item.Size, item.SHA256, item.S3})
		}
	}
	shared.JSON(w, 200, map[string]any{"items": items})
}

func (s *Store) schema(w http.ResponseWriter, r *http.Request) {
	s.sourceSchema(w, r.PathValue("dataset"), "dataset")
}

func (s *Store) resultSchema(w http.ResponseWriter, r *http.Request) {
	s.sourceSchema(w, r.PathValue("result"), "result")
}

func (s *Store) sourceSchema(w http.ResponseWriter, id, kind string) {
	root, err := s.openSource(kind)
	if err != nil {
		shared.Error(w, 503, "ANALYSIS_STORAGE_UNAVAILABLE")
		return
	}
	defer root.Close()
	dataset, err := readDataset(root, id, kind)
	if err != nil {
		shared.Error(w, 404, "ANALYSIS_DATA_UNAVAILABLE")
		return
	}
	shared.JSON(w, 200, struct {
		Dataset
		ProjectStorage bool `json:"project_storage,omitempty"`
	}{dataset, kind == "dataset" && s.datasetDir != ""})
}

func (s *Store) upload(w http.ResponseWriter, r *http.Request, kind string) {
	name := r.URL.Query()["name"]
	if len(name) != 1 || !shared.AnalysisFilename(name[0]) {
		shared.Error(w, 400, "INVALID_DATASET_UPLOAD")
		return
	}
	s.save(w, r, kind, name[0], nil)
}

func (s *Store) addBucket(w http.ResponseWriter, r *http.Request) {
	var ref shared.PublicBucket
	if !shared.Decode(w, r, &ref, shared.AnalysisRequestLimit) {
		return
	}
	if ref.Bucket == "" || ref.Region == "" || len(ref.Bucket) > 255 || len(ref.Region) > 63 || len(ref.URL) > 2048 {
		shared.Error(w, 400, "INVALID_PUBLIC_BUCKET")
		return
	}
	s.save(w, r, "dataset", "s3://"+ref.Bucket, &ref)
}

func (s *Store) save(w http.ResponseWriter, r *http.Request, kind, name string, ref *shared.PublicBucket) {
	if !s.uploads.TryLock() {
		shared.Error(w, 429, "ANALYSIS_UPLOAD_BUSY")
		return
	}
	defer s.uploads.Unlock()
	controller := http.NewResponseController(w)
	_ = controller.SetReadDeadline(time.Now().Add(shared.AnalysisUploadTimeout))
	defer func() { _ = controller.SetReadDeadline(time.Time{}) }()
	root, err := s.openSource(kind)
	if err != nil {
		shared.Error(w, 503, "ANALYSIS_STORAGE_UNAVAILABLE")
		return
	}
	defer root.Close()
	if kind == "dataset" && s.datasetDir != "" {
		// Workers share the quota and must never clean up another upload.
		lock, err := root.Open(".")
		if err != nil {
			shared.Error(w, 503, "ANALYSIS_STORAGE_UNAVAILABLE")
			return
		}
		defer lock.Close()
		if err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
			shared.Error(w, 429, "ANALYSIS_UPLOAD_BUSY")
			return
		}
	}
	records, err := s.datasetRecords(root, true)
	if err != nil {
		shared.Error(w, 503, "ANALYSIS_STORAGE_UNAVAILABLE")
		return
	}
	available := int64(maxStorage)
	for _, record := range records {
		available -= record.Size
	}
	if available <= 0 || len(records) >= maxEntries {
		shared.Error(w, 507, "ANALYSIS_STORAGE_LIMIT")
		return
	}
	id := shared.NewID(kind + "_")
	tmp := ".upload_" + id
	if err := root.Mkdir(tmp, 0700); err != nil {
		shared.Error(w, 503, "ANALYSIS_STORAGE_UNAVAILABLE")
		return
	}
	defer root.RemoveAll(tmp)
	dataset := Dataset{ID: id, Name: name}
	if ref != nil {
		dataset.Format, dataset.S3, dataset.Columns = "s3", ref, []Column{}
	} else if !s.stageTable(w, r, root, tmp, available, &dataset) {
		return
	}
	data, err := json.Marshal(dataset)
	if err != nil || len(data) > maxSchema {
		shared.Error(w, 422, "ANALYSIS_SCHEMA_TOO_WIDE")
		return
	}
	if err = root.WriteFile(path.Join(tmp, "metadata.json"), data, 0400); err != nil {
		shared.Error(w, 503, "ANALYSIS_STORAGE_UNAVAILABLE")
		return
	}
	if r.Context().Err() != nil {
		return
	}
	if err = root.Rename(tmp, id); err != nil {
		shared.Error(w, 503, "ANALYSIS_STORAGE_UNAVAILABLE")
		return
	}
	shared.JSON(w, 201, dataset)
}

func (s *Store) stageTable(w http.ResponseWriter, r *http.Request, root *os.Root, tmp string, available int64, dataset *Dataset) bool {
	limit := min(available, shared.AnalysisUploadLimit)
	if r.ContentLength > limit {
		shared.Error(w, 413, "DATASET_TOO_LARGE")
		return false
	}
	format := strings.ToLower(path.Ext(dataset.Name))[1:]
	file := path.Join(tmp, "data."+format)
	f, err := root.OpenFile(file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		shared.Error(w, 503, "ANALYSIS_STORAGE_UNAVAILABLE")
		return false
	}
	hash := sha256.New()
	size, err := io.Copy(io.MultiWriter(f, hash), io.LimitReader(r.Body, limit+1))
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if size > limit {
		shared.Error(w, 413, "DATASET_TOO_LARGE")
		return false
	}
	if err != nil || closeErr != nil || r.Context().Err() != nil {
		var bodyLimit *http.MaxBytesError
		if errors.As(err, &bodyLimit) {
			shared.Error(w, 413, "DATASET_TOO_LARGE")
		} else {
			shared.Error(w, 400, "ANALYSIS_UPLOAD_INCOMPLETE")
		}
		return false
	}
	if size == 0 {
		shared.Error(w, 422, "INVALID_DATASET")
		return false
	}
	dataset.Format, dataset.Size, dataset.SHA256 = format, size, hex.EncodeToString(hash.Sum(nil))
	var result engineResult
	if !s.query(w, r, root, file, engineRequest{Format: format}, &result) {
		return false
	}
	dataset.Columns = result.Columns
	if err = root.Chmod(file, 0400); err != nil {
		shared.Error(w, 503, "ANALYSIS_STORAGE_UNAVAILABLE")
		return false
	}
	return true
}

type engineRequest struct {
	Format  string       `json:"format"`
	Scratch string       `json:"scratch"`
	Columns []Column     `json:"columns,omitempty"`
	Preview *dataRequest `json:"preview,omitempty"`
}

type engineResult struct {
	Total     *int64            `json:"total,omitempty"`
	Raster    json.RawMessage   `json:"raster,omitempty"`
	Excluded  int64             `json:"excluded,omitempty"`
	Columns   []Column          `json:"columns"`
	Rows      []json.RawMessage `json:"rows"`
	HasMore   bool              `json:"has_more"`
	Sampled   bool              `json:"sampled"`
	Truncated bool              `json:"truncated"`
	Error     string            `json:"error,omitempty"`
}

func (s *Store) query(w http.ResponseWriter, r *http.Request, root *os.Root, file string, request engineRequest, result *engineResult) bool {
	select {
	case s.querySlots <- struct{}{}:
		defer func() { <-s.querySlots }()
	default:
		shared.Error(w, 429, "ANALYSIS_QUERY_BUSY")
		return false
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	select {
	case s.queryActive <- struct{}{}:
		defer func() { <-s.queryActive }()
	case <-ctx.Done():
		shared.Error(w, 504, "ANALYSIS_QUERY_TIMEOUT")
		return false
	}
	source, err := openRegular(root, file)
	if err != nil {
		shared.Error(w, 404, "ANALYSIS_DATA_UNAVAILABLE")
		return false
	}
	defer source.Close()
	scratch, err := s.open()
	if err != nil {
		shared.Error(w, 503, "ANALYSIS_STORAGE_UNAVAILABLE")
		return false
	}
	defer scratch.Close()
	tmp := ".query_" + shared.NewID("")
	if err := scratch.Mkdir(tmp, 0700); err != nil {
		shared.Error(w, 503, "ANALYSIS_STORAGE_UNAVAILABLE")
		return false
	}
	defer scratch.RemoveAll(tmp)
	request.Scratch = filepath.Join(s.dir, tmp)
	cmd := exec.CommandContext(ctx, s.python, "-I", "-c", duckDBProgram)
	// DuckDB starts native threads on import. Per-thread glibc arenas can
	// exhaust the engine's address-space cap even for a small query.
	cmd.Env = []string{"LANG=C.UTF-8", "MALLOC_ARENA_MAX=1", "HOME=" + request.Scratch, "TMPDIR=" + request.Scratch}
	cmd.Dir = request.Scratch
	cmd.ExtraFiles = []*os.File{source}
	body, _ := json.Marshal(request)
	cmd.Stdin = strings.NewReader(string(body))
	out := shared.NewCappedOutput(maxResponse)
	cmd.Stdout = out
	err = cmd.Run()
	switch {
	case ctx.Err() != nil:
		shared.Error(w, 504, "ANALYSIS_QUERY_TIMEOUT")
	case err != nil:
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			shared.Error(w, 422, "ANALYSIS_QUERY_FAILED")
		} else {
			shared.Error(w, 503, "ANALYSIS_ENGINE_UNAVAILABLE")
		}
	case out.Overflow || json.Unmarshal(out.Data, result) != nil:
		shared.Error(w, 422, "ANALYSIS_RESPONSE_TOO_LARGE")
	case result.Error == "ANALYSIS_ENGINE_UNAVAILABLE":
		shared.Error(w, 503, result.Error)
	case result.Error != "":
		shared.Error(w, 422, result.Error)
	default:
		return true
	}
	return false
}

func (s *Store) deleteDataset(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("dataset")
	if s.datasetDir == "" {
		shared.Error(w, 409, "PROJECT_DATASETS_UNAVAILABLE")
		return
	}
	root, err := s.openSource("dataset")
	if err != nil {
		shared.Error(w, 503, "ANALYSIS_STORAGE_UNAVAILABLE")
		return
	}
	defer root.Close()
	lock, err := root.Open(".")
	if err != nil {
		shared.Error(w, 503, "ANALYSIS_STORAGE_UNAVAILABLE")
		return
	}
	defer lock.Close()
	if err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		shared.Error(w, 429, "ANALYSIS_UPLOAD_BUSY")
		return
	}
	if _, err = readDataset(root, id, "dataset"); err != nil {
		shared.Error(w, 404, "ANALYSIS_DATA_UNAVAILABLE")
		return
	}
	// Hide the entire snapshot atomically. Upload cleanup reclaims interrupted deletions.
	tmp := shared.NewID(".upload_delete_")
	if err = root.Rename(id, tmp); err != nil {
		shared.Error(w, 503, "ANALYSIS_STORAGE_UNAVAILABLE")
		return
	}
	_ = root.RemoveAll(tmp)
	shared.JSON(w, 200, map[string]bool{"deleted": true})
}
