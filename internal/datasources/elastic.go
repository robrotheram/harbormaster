package datasources

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
)

func (s source) search(ctx context.Context, transport http.RoundTripper) ([]byte, error) {
	body := map[string]any{"size": maxRows, "track_total_hits": true, "_source": s.Fields}
	if s.Query != nil {
		body["query"] = s.Query
	}
	data, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, "POST", strings.TrimRight(s.URL, "/")+"/"+s.Index+"/_search", bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if s.APIKey != "" {
		req.Header.Set("Authorization", "ApiKey "+s.APIKey)
	}
	client := http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, errIncomplete
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if len(raw) > maxBytes {
		return nil, ErrLimit
	}
	var result struct {
		TimedOut bool                 `json:"timed_out"`
		Shards   struct{ Failed int } `json:"_shards"`
		Hits     struct {
			Total struct {
				Value    int
				Relation string
			}
			Hits []struct {
				Source json.RawMessage `json:"_source"`
			}
		}
	}
	if json.Unmarshal(raw, &result) != nil || result.TimedOut || result.Shards.Failed != 0 || result.Hits.Total.Relation != "eq" {
		return nil, errIncomplete
	}
	if result.Hits.Total.Value > maxRows {
		return nil, ErrLimit
	}
	if result.Hits.Total.Value != len(result.Hits.Hits) {
		return nil, errIncomplete
	}
	var b snapshot
	if err := b.add(s.Fields); err != nil {
		return nil, err
	}
	for _, hit := range result.Hits.Hits {
		var fields map[string]json.RawMessage
		if json.Unmarshal(hit.Source, &fields) != nil || fields == nil {
			return nil, errIncomplete
		}
		row := make([]string, len(s.Fields))
		for i, key := range s.Fields {
			v := fields[key]
			if len(v) == 0 || string(v) == "null" {
				continue
			}
			if v[0] == '"' {
				if err := json.Unmarshal(v, &row[i]); err != nil {
					return nil, err
				}
			} else {
				row[i] = string(v)
			}
		}
		if err := b.add(row); err != nil {
			return nil, err
		}
	}
	return b.result()
}
