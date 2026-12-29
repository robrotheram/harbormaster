package datasources

import (
	"encoding/json"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"time"

	"agent-workbench/internal/gateway"
	"agent-workbench/internal/shared"
)

// Connection is write-only. Targets are supplied independently on each import.
type Connection struct {
	URL          string `json:"url"`
	APIKey       string `json:"api_key"`
	Region       string `json:"region"`
	Bucket       string `json:"bucket"`
	AccessKey    string `json:"access_key"`
	SecretKey    string `json:"secret_key"`
	SessionToken string `json:"session_token"`
	Anonymous    bool   `json:"anonymous"`
	PathStyle    bool   `json:"path_style"`
	snowflakeConfig
}

type Target struct {
	SQL    string          `json:"sql"`
	Key    string          `json:"key"`
	Index  string          `json:"index"`
	Fields []string        `json:"fields"`
	Query  json.RawMessage `json:"query"`
}

var regionName = regexp.MustCompile(`^[a-z0-9][-a-z0-9]{0,62}$`)

func (c Connection) Valid(kind string) bool {
	_, ok := c.source(kind)
	return ok
}

func (c Connection) source(kind string) (source, bool) {
	s := source{Description: Description{Kind: kind}, URL: c.URL, APIKey: c.APIKey, snowflakeConfig: c.snowflakeConfig,
		s3Config: s3Config{Bucket: c.Bucket, Region: c.Region, AccessKey: c.AccessKey, SecretKey: c.SecretKey, SessionToken: c.SessionToken, PathStyle: c.PathStyle, Anonymous: c.Anonymous}}
	if kind != "s3" && s.s3Config != (s3Config{}) || kind != "snowflake" && c.snowflakeConfig != (snowflakeConfig{}) || kind != "elasticsearch" && c.APIKey != "" {
		return source{}, false
	}
	if kind == "s3" {
		if !regionName.MatchString(c.Region) || !indexName.MatchString(c.Bucket) || !s.validCredentials() {
			return source{}, false
		}
		if c.URL == "" {
			return s, true
		}
	}
	u, err := url.Parse(c.URL)
	if err != nil || u.Hostname() == "" || u.Fragment != "" || strings.ContainsAny(u.Host, "%,/\\") || strings.ContainsAny(c.URL, "\x00\r\n") {
		return source{}, false
	}
	if addr, err := netip.ParseAddr(u.Hostname()); err == nil {
		if !gateway.PublicDestination(addr.Unmap()) {
			return source{}, false
		}
	} else if !strings.Contains(strings.TrimSuffix(u.Hostname(), "."), ".") {
		return source{}, false
	}
	if kind == "postgresql" {
		// Do not pass arbitrary driver parameters (file paths, service names,
		// host overrides or fallback addresses) to the control plane's driver.
		password, ok := u.User.Password()
		if u.User == nil || (u.Scheme != "postgres" && u.Scheme != "postgresql") || u.User.Username() == "" || !ok || password == "" || len(u.Path) < 2 || strings.ContainsAny(u.Path[1:], "/\x00") {
			return source{}, false
		}
		switch u.RawQuery {
		case "", "sslmode=require", "sslmode=verify-full":
		default:
			return source{}, false
		}
		u.RawQuery = "sslmode=verify-full"
		s.URL = u.String()
		return s, true
	}
	if u.Scheme != "https" || u.User != nil || u.RawQuery != "" || u.ForceQuery || strings.Trim(u.Path, "/") != "" {
		return source{}, false
	}
	switch kind {
	case "snowflake":
		return s, c.Token != "" && c.Warehouse != "" && strings.HasSuffix(strings.ToLower(u.Hostname()), ".snowflakecomputing.com")
	case "elasticsearch":
		return s, c.APIKey != ""
	case "s3":
		return s, true
	}
	return source{}, false
}

func (c *Catalog) Personal(desc Description, connection Connection, target Target) (Import, error) {
	s, ok := connection.source(desc.Kind)
	if !ok {
		return nil, errInvalid
	}
	s.Description = desc
	if desc.Kind == "postgresql" || desc.Kind == "snowflake" {
		// Catch accidental non-query submissions. The database role enforces read-only access.
		words := strings.Fields(target.SQL)
		if len(words) == 0 || (!strings.EqualFold(words[0], "select") && !strings.EqualFold(words[0], "with")) {
			return nil, errInvalid
		}
	}
	s.SQL = target.SQL
	s.Key = target.Key
	s.Index = target.Index
	s.Fields = target.Fields
	if len(target.Query) > 0 {
		q, err := shared.PolicyJSON(target.Query)
		if err != nil {
			return nil, errInvalid
		}
		s.Query = q
	}
	if !s.validConfig() {
		return nil, errInvalid
	}
	transport, err := personalTransport()
	if err != nil {
		return nil, err
	}
	return c.importer(s, transport), nil
}

func personalTransport() (*http.Transport, error) {
	// User destinations must never grant access to the control plane's
	// private networks. The policy checks resolved IPs on every dial.
	transport, err := (gateway.NetworkPolicy{AllowedCIDRs: []string{"0.0.0.0/0", "::/0"}}).Transport(nil)
	if err != nil {
		return nil, err
	}
	transport.ResponseHeaderTimeout = 30 * time.Second
	return transport, nil
}
