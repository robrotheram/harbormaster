package protocol

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"time"
)

type Client struct {
	endpoint, token string
	http            *http.Client
}

func NewClient(origin, token string) (*Client, error) {
	if origin == "" && token == "" {
		return nil, nil
	}
	u, err := url.Parse(origin)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || (u.Scheme != "http" && u.Scheme != "https") || len(token) < 32 {
		return nil, errors.New("assistant requires a fixed HTTP origin and a dedicated token")
	}
	return &Client{origin + TodayPath, token, &http.Client{
		Timeout: 5 * time.Second, Transport: &http.Transport{IdleConnTimeout: time.Minute},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}, nil
}

func (c *Client) Order(ctx context.Context, in Request) (Order, error) {
	var out Order
	data, err := json.Marshal(in)
	if err != nil || len(data) > MaxBody {
		return out, errors.New("invalid assistant request")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.endpoint, bytes.NewReader(data))
	if err != nil {
		return out, err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return out, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == 409 {
		return out, ErrConflict
	}
	if resp.StatusCode != 200 {
		return out, errors.New("assistant unavailable")
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, MaxBody+1))
	if err != nil || len(b) > MaxBody || json.Unmarshal(b, &out) != nil || out.IDs == nil || out.Revision < 0 || len(out.IDs) != len(in.Eligible) {
		return Order{}, errors.New("invalid assistant response")
	}
	return out, nil
}
