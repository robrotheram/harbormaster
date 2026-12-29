package datasources

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"agent-workbench/internal/shared"
)

type snowflakeConfig struct {
	Token     string `json:"token"`
	Warehouse string `json:"warehouse"`
	Database  string `json:"database"`
	Schema    string `json:"schema"`
	Role      string `json:"role"`
}

type statementResult struct {
	StatementHandle   string
	ResultSetMetaData struct {
		NumRows       int
		RowType       []struct{ Name string }
		PartitionInfo []struct{ RowCount int }
	}
	Data [][]*string
}

func (s source) snowflake(ctx context.Context, transport http.RoundTripper) ([]byte, error) {
	statement := map[string]any{
		"statement": s.SQL, "warehouse": s.Warehouse, "timeout": 25,
		"parameters": map[string]string{
			"DATE_OUTPUT_FORMAT": "YYYY-MM-DD", "TIME_OUTPUT_FORMAT": "HH24:MI:SS.FF9",
			"TIMESTAMP_NTZ_OUTPUT_FORMAT": "YYYY-MM-DD HH24:MI:SS.FF9",
			"TIMESTAMP_LTZ_OUTPUT_FORMAT": "YYYY-MM-DD HH24:MI:SS.FF9 TZH:TZM",
			"TIMESTAMP_TZ_OUTPUT_FORMAT":  "YYYY-MM-DD HH24:MI:SS.FF9 TZH:TZM",
		},
	}
	for name, value := range map[string]string{"database": s.Database, "schema": s.Schema, "role": s.Role} {
		if value != "" {
			statement[name] = value
		}
	}
	payload, err := json.Marshal(statement)
	if err != nil {
		return nil, err
	}
	base := strings.TrimRight(s.URL, "/") + "/api/v2/statements"
	client := &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	remaining := int64(maxBytes)
	// Construct every request on the configured origin, including status polls
	// and additional result partitions. Never forward a token to a response URL.
	fetch := func(method, url string, body io.Reader) (statementResult, int, error) {
		var result statementResult
		req, err := http.NewRequestWithContext(ctx, method, url, body)
		if err != nil {
			return result, 0, err
		}
		req.Header.Set("Authorization", "Bearer "+s.Token)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json")
		req.Header.Set("User-Agent", "Harbormaster/1.0")
		resp, err := client.Do(req)
		if err != nil {
			return result, 0, err
		}
		defer resp.Body.Close()
		if resp.StatusCode != 200 && resp.StatusCode != 202 && resp.StatusCode != 429 {
			return result, 0, errIncomplete
		}
		raw, err := io.ReadAll(io.LimitReader(resp.Body, remaining+1))
		if err != nil {
			return result, 0, err
		}
		remaining -= int64(len(raw))
		if remaining < 0 {
			return result, 0, ErrLimit
		}
		err = json.Unmarshal(raw, &result)
		return result, resp.StatusCode, err
	}
	result, status, err := fetch("POST", base, bytes.NewReader(payload))
	for err == nil && status != 200 {
		if !shared.ValidID(result.StatementHandle) {
			return nil, errIncomplete
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(500 * time.Millisecond):
		}
		result, status, err = fetch("GET", base+"/"+result.StatementHandle, nil)
	}
	if err != nil {
		return nil, err
	}
	meta := result.ResultSetMetaData
	if meta.NumRows > maxRows {
		return nil, ErrLimit
	}
	names := make([]string, len(meta.RowType))
	for i, c := range meta.RowType {
		names[i] = c.Name
	}
	if !validColumns(names) || !shared.ValidID(result.StatementHandle) {
		return nil, errIncomplete
	}
	if meta.NumRows == 0 && len(result.Data) == 0 {
		return nil, ErrEmpty
	}
	if len(meta.PartitionInfo) == 0 || len(meta.PartitionInfo) > meta.NumRows {
		return nil, errIncomplete
	}
	var b snapshot
	if err := b.add(names); err != nil {
		return nil, err
	}
	for i, part := range meta.PartitionInfo {
		page := result
		if i > 0 {
			page, status, err = fetch("GET", base+"/"+result.StatementHandle+"?partition="+strconv.Itoa(i), nil)
			if err != nil {
				return nil, err
			}
		}
		if status != 200 || part.RowCount != len(page.Data) {
			return nil, errIncomplete
		}
		for _, cells := range page.Data {
			if len(cells) != len(names) {
				return nil, errIncomplete
			}
			row := make([]string, len(names))
			for j, v := range cells {
				if v != nil {
					row[j] = *v
				}
			}
			if err := b.add(row); err != nil {
				return nil, err
			}
		}
	}
	if b.rows-1 != meta.NumRows {
		return nil, errIncomplete
	}
	return b.result()
}
