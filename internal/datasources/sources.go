// Package datasources executes bounded reads for project dataset imports.
package datasources

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"agent-workbench/internal/shared"
	"github.com/jackc/pgx/v5"
)

const (
	maxRows  = 10000
	maxBytes = 16 << 20
)

var (
	ErrBusy       = errors.New("import capacity reached")
	ErrLimit      = errors.New("snapshot exceeds import limit")
	ErrEmpty      = errors.New("empty snapshot")
	errInvalid    = errors.New("invalid data source")
	errIncomplete = errors.New("incomplete search")
	indexName     = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]*$`)
)

type Description struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
	Personal bool   `json:"personal,omitempty"`
}

type source struct {
	Description
	s3Config
	snowflakeConfig
	Project string         `json:"project"`
	URL     string         `json:"url"`
	SQL     string         `json:"sql,omitempty"`
	Index   string         `json:"index,omitempty"`
	APIKey  string         `json:"api_key,omitempty"`
	Fields  []string       `json:"fields,omitempty"`
	Query   map[string]any `json:"query,omitempty"`
}

type Catalog struct {
	sources []source
	slots   chan struct{}
}

func NewCatalog() *Catalog { return &Catalog{slots: make(chan struct{}, 2)} }

func Load(path string) (*Catalog, error) {
	if path == "" {
		return nil, nil
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	return parse(file)
}

func parse(r io.Reader) (*Catalog, error) {
	c := NewCatalog()
	d := json.NewDecoder(r)
	d.DisallowUnknownFields()
	d.UseNumber()
	if d.Decode(&c.sources) != nil || c.sources == nil || d.Decode(new(any)) != io.EOF {
		return nil, errInvalid
	}
	seen := map[[2]string]bool{}
	for _, s := range c.sources {
		key := [2]string{s.Project, s.ID}
		if seen[key] || !shared.ValidID(s.Project) || !shared.ValidID(s.ID) || strings.TrimSpace(s.Name) == "" || len(s.Name) > 100 || strings.ContainsAny(s.Name, "\r\n\x00") {
			return nil, errInvalid
		}
		seen[key] = true
		if !s.validConfig() {
			return nil, errInvalid
		}
	}
	return c, nil
}

func (s source) validConfig() bool {
	if s.Kind != "s3" && s.s3Config != (s3Config{}) || s.Kind != "snowflake" && s.snowflakeConfig != (snowflakeConfig{}) {
		return false
	}
	if s.Kind != "elasticsearch" && (s.Index != "" || s.APIKey != "" || s.Fields != nil || s.Query != nil) {
		return false
	}
	if s.Kind == "s3" && s.URL == "" {
		return s.validS3()
	}
	u, err := url.Parse(s.URL)
	if err != nil || u.Hostname() == "" || u.Fragment != "" {
		return false
	}
	if s.Kind == "postgresql" {
		if (u.Scheme != "postgres" && u.Scheme != "postgresql") || strings.TrimSpace(s.SQL) == "" {
			return false
		}
		_, err := pgx.ParseConfig(s.URL)
		return err == nil
	}
	if u.User != nil || u.RawQuery != "" || u.ForceQuery {
		return false
	}
	switch s.Kind {
	case "s3":
		return s.validS3() && (u.Scheme == "https" || u.Scheme == "http" && s.AllowHTTP) && strings.Trim(u.Path, "/") == ""
	case "snowflake":
		return u.Scheme == "https" && strings.Trim(u.Path, "/") == "" && strings.TrimSpace(s.Token) != "" && strings.TrimSpace(s.SQL) != "" && strings.TrimSpace(s.Warehouse) != ""
	case "elasticsearch":
		if u.Scheme != "https" || !indexName.MatchString(s.Index) || s.SQL != "" || !validColumns(s.Fields) {
			return false
		}
		for _, field := range s.Fields {
			if strings.ContainsAny(field, ".*?") {
				return false
			}
		}
		return true
	default:
		return false
	}
}

func validColumns(names []string) bool {
	seen := map[string]bool{}
	for _, name := range names {
		key := strings.ToLower(name)
		if strings.TrimSpace(key) == "" || seen[key] {
			return false
		}
		seen[key] = true
	}
	return len(names) > 0 && len(names) <= 256
}

func (c *Catalog) List(project string) []Description {
	items := []Description{}
	if c != nil {
		for _, s := range c.sources {
			if s.Project == project {
				items = append(items, s.Description)
			}
		}
	}
	return items
}

// Import holds a slot until the worker has consumed the snapshot.
type Import func(context.Context, func(string, io.Reader)) error

func (c *Catalog) Resolve(project, id string) Import {
	if c == nil {
		return nil
	}
	for _, s := range c.sources {
		if s.Project != project || s.ID != id {
			continue
		}
		return c.importer(s, nil)
	}
	return nil
}

func (c *Catalog) importer(s source, transport *http.Transport) Import {
	return func(ctx context.Context, consume func(string, io.Reader)) error {
		select {
		case c.slots <- struct{}{}:
			defer func() { <-c.slots }()
		default:
			return ErrBusy
		}
		if s.Kind == "s3" {
			return s.object(ctx, consume, transport)
		}
		ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		clientTransport := http.DefaultTransport
		if transport != nil {
			clientTransport = transport
		}
		var data []byte
		var err error
		switch s.Kind {
		case "postgresql":
			data, err = s.postgres(ctx, transport)
		case "elasticsearch":
			data, err = s.search(ctx, clientTransport)
		case "snowflake":
			data, err = s.snowflake(ctx, clientTransport)
		default:
			return errInvalid
		}
		if err == nil {
			consume(s.ID+".csv", bytes.NewReader(data))
		}
		return err
	}
}

type snapshot struct {
	bytes.Buffer
	rows   int
	writer *csv.Writer
}

func (b *snapshot) add(row []string) error {
	if b.rows > maxRows {
		return ErrLimit
	}
	size := b.Len()
	for _, v := range row {
		size += len(v)
		if size > maxBytes {
			return ErrLimit
		}
	}
	// A blank line would drop a single-column NULL row during CSV parsing.
	if len(row) == 1 && row[0] == "" {
		b.WriteString("\"\"\n")
		if b.Len() > maxBytes {
			return ErrLimit
		}
		b.rows++
		return nil
	}
	if b.writer == nil {
		b.writer = csv.NewWriter(b)
	}
	w := b.writer
	if err := w.Write(row); err != nil {
		return err
	}
	w.Flush()
	if b.Len() > maxBytes {
		return ErrLimit
	}
	b.rows++
	return w.Error()
}

func (b *snapshot) result() ([]byte, error) {
	if b.rows < 2 {
		return nil, ErrEmpty
	}
	return b.Bytes(), nil
}

func (s source) postgres(ctx context.Context, transport *http.Transport) ([]byte, error) {
	cfg, err := pgx.ParseConfig(s.URL)
	if err != nil {
		return nil, err
	}
	if transport != nil {
		cfg.DialFunc = transport.DialContext
		cfg.MaxProtocolMessageBodyLen = maxBytes
	}
	db, err := pgx.ConnectConfig(ctx, cfg)
	if err != nil {
		return nil, err
	}
	defer db.Close(ctx)
	tx, err := db.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	rows, err := tx.Query(ctx, s.SQL, pgx.QueryResultFormats{pgx.TextFormatCode})
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var b snapshot
	names := []string{}
	for _, f := range rows.FieldDescriptions() {
		names = append(names, f.Name)
	}
	if !validColumns(names) {
		return nil, errInvalid
	}
	if err := b.add(names); err != nil {
		return nil, err
	}
	for rows.Next() {
		row := make([]string, len(names))
		remaining := maxBytes - b.Len()
		for i, v := range rows.RawValues() {
			remaining -= len(v)
			if remaining < 0 {
				return nil, ErrLimit
			}
			row[i] = string(v)
		}
		if err := b.add(row); err != nil {
			return nil, err
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return b.result()
}
