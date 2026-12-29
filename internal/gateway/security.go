// Package gateway implements the inference gateway and shared gateway security.
package gateway

import (
	"agent-workbench/internal/shared"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"
)

var ErrDenied = errors.New("access denied")

type Identity struct {
	Connections *shared.ConnectionPolicy `json:"connections,omitempty"`
	WorkspaceID string                   `json:"workspace_id"`
	ProjectID   string                   `json:"project_id"`
	PrincipalID string                   `json:"principal_id"`
}
type Verifier func(context.Context, string, string) (Identity, error)

// NewVerifier trusts only the configured controller, never caller identity headers.
func NewVerifier(controllerURL, serviceToken string) (Verifier, error) {
	u, err := url.Parse(controllerURL)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") || serviceToken == "" {
		return nil, ErrDenied
	}
	u.Path = "/v1/grants/verify"
	client := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil, TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12}}, CheckRedirect: NoRedirect}
	return func(ctx context.Context, token, audience string) (Identity, error) {
		var id Identity
		body, _ := json.Marshal(map[string]string{"token": token, "audience": audience})
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, u.String(), strings.NewReader(string(body)))
		if err != nil {
			return id, ErrDenied
		}
		req.Header.Set("Authorization", "Bearer "+serviceToken)
		req.Header.Set("Content-Type", "application/json")
		res, err := client.Do(req)
		if err != nil {
			return id, ErrDenied
		}
		defer res.Body.Close()
		b, err := ReadBounded(res.Body, 32<<10)
		if err != nil || res.StatusCode != http.StatusOK || json.Unmarshal(b, &id) != nil || !ValidIdentity(id) {
			return Identity{}, ErrDenied
		}
		return id, nil
	}, nil
}
func ValidIdentity(id Identity) bool {
	return id.WorkspaceID != "" && id.ProjectID != "" && id.PrincipalID != ""
}
func Authenticate(r *http.Request, verify Verifier, audience string) (Identity, error) {
	v := r.Header.Get("Authorization")
	if verify == nil || !strings.HasPrefix(v, "Bearer ") || len(v) > 8192 {
		return Identity{}, ErrDenied
	}
	token := strings.TrimPrefix(v, "Bearer ")
	if token == "" || strings.ContainsAny(token, " \t\r\n") {
		return Identity{}, ErrDenied
	}
	id, err := verify(r.Context(), token, audience)
	if err != nil || !ValidIdentity(id) {
		return Identity{}, ErrDenied
	}
	return id, nil
}
func NoRedirect(*http.Request, []*http.Request) error { return ErrDenied }
func ReadBounded(r io.Reader, limit int64) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil || int64(len(b)) > limit {
		return nil, ErrDenied
	}
	return b, nil
}
func ReadSecret(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", ErrDenied
	}
	defer f.Close()
	b, err := ReadBounded(f, 64<<10)
	if err != nil {
		return "", ErrDenied
	}
	s := strings.TrimSpace(string(b))
	if s == "" || strings.ContainsAny(s, "\r\n") {
		return "", ErrDenied
	}
	return s, nil
}
func ReadConfig(path string, dst any) error {
	f, err := os.Open(path)
	if err != nil {
		return ErrDenied
	}
	defer f.Close()
	b, err := ReadBounded(f, 1<<20)
	if err != nil {
		return err
	}
	return Decode(b, dst)
}
func Decode(b []byte, dst any) error {
	if _, err := shared.PolicyJSON(b); err != nil {
		return ErrDenied
	}
	d := json.NewDecoder(strings.NewReader(string(b)))
	d.DisallowUnknownFields()
	if err := d.Decode(dst); err != nil {
		return ErrDenied
	}
	var extra any
	if err := d.Decode(&extra); err != io.EOF {
		return ErrDenied
	}
	return nil
}

// NetworkPolicy is operator controlled. Use CIDRs, exact DNS names, or both
// to constrain destinations. Private addresses require explicit CIDRs.
// DNS is checked at dial time and only a checked IP is dialed.
// Proxy environment variables are intentionally ignored.
type NetworkPolicy struct {
	AllowedCIDRs []string `json:"allowed_cidrs,omitempty"`
	AllowedHosts []string `json:"allowed_hosts,omitempty"`
	CAFile       string   `json:"ca_file,omitempty"`
	AllowPrivate bool     `json:"allow_private,omitempty"`
}

func HTTPSOrigin(origin string) (*url.URL, error) {
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.RawPath != "" || (u.Path != "" && u.Path != "/") {
		return nil, ErrDenied
	}
	u.Path = ""
	return u, nil
}
func (p NetworkPolicy) Transport(cert *tls.Certificate) (*http.Transport, error) {
	return p.transport(cert, net.DefaultResolver.LookupNetIP)
}

func (p NetworkPolicy) transport(cert *tls.Certificate, lookup func(context.Context, string, string) ([]netip.Addr, error)) (*http.Transport, error) {
	if len(p.AllowedCIDRs) == 0 && len(p.AllowedHosts) == 0 {
		return nil, ErrDenied
	}
	prefixes := make([]netip.Prefix, 0, len(p.AllowedCIDRs))
	for _, raw := range p.AllowedCIDRs {
		v, err := netip.ParsePrefix(raw)
		if err != nil {
			return nil, ErrDenied
		}
		prefixes = append(prefixes, v)
	}
	hosts := make(map[string]bool, len(p.AllowedHosts))
	for _, host := range p.AllowedHosts {
		host = strings.ToLower(strings.TrimSuffix(host, "."))
		if !validPolicyHostname(host) {
			return nil, ErrDenied
		}
		hosts[host] = true
	}
	tc := &tls.Config{MinVersion: tls.VersionTLS12}
	if p.CAFile != "" {
		b, err := os.ReadFile(p.CAFile)
		if err != nil {
			return nil, ErrDenied
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(b) {
			return nil, ErrDenied
		}
		tc.RootCAs = pool
	}
	if cert != nil {
		tc.Certificates = []tls.Certificate{*cert}
	}
	allowed := func(ip netip.Addr) bool {
		ip = ip.Unmap()
		// Unspecified/multicast addresses are never valid service destinations.
		if ip.IsUnspecified() || ip.IsMulticast() {
			return false
		}
		if !p.AllowPrivate && !publicDestination(ip) {
			return false
		}
		if len(prefixes) == 0 {
			return publicDestination(ip)
		}
		return slices.ContainsFunc(prefixes, func(prefix netip.Prefix) bool {
			return prefix.Contains(ip)
		})
	}
	dial := func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, ErrDenied
		}
		if len(hosts) != 0 && !hosts[strings.ToLower(strings.TrimSuffix(host, "."))] {
			return nil, ErrDenied
		}
		ips, err := lookup(ctx, "ip", host)
		if err != nil || len(ips) == 0 {
			return nil, ErrDenied
		}
		d := net.Dialer{Timeout: 5 * time.Second}
		for _, ip := range ips {
			// A dual-stack DNS answer may include addresses outside the policy.
			// Dial only approved literals, without resolving the hostname again.
			if !allowed(ip) {
				continue
			}
			conn, err := d.DialContext(ctx, "tcp", net.JoinHostPort(ip.String(), port))
			if err == nil {
				return conn, nil
			}
		}
		return nil, ErrDenied
	}
	return &http.Transport{Proxy: nil, DialContext: dial, TLSClientConfig: tc, TLSHandshakeTimeout: 5 * time.Second, ResponseHeaderTimeout: 15 * time.Second, MaxResponseHeaderBytes: 32 << 10, DisableKeepAlives: true}, nil
}

// IPv6 outside the global unicast allocation includes translation and deprecated
// address formats. The IANA special-purpose ranges within that allocation, and
// the IPv4 special-purpose ranges, are excluded even if individually routable.
var ipv6GlobalUnicast = netip.MustParsePrefix("2000::/3")

var specialPurposeDestinations = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.31.196.0/24"),
	netip.MustParsePrefix("192.52.193.0/24"),
	netip.MustParsePrefix("192.88.99.0/24"),
	netip.MustParsePrefix("192.175.48.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("2001::/23"),
	netip.MustParsePrefix("2001:db8::/32"),
	netip.MustParsePrefix("2002::/16"),
	netip.MustParsePrefix("2620:4f:8000::/48"),
	netip.MustParsePrefix("3fff::/20"),
}

// PublicDestination excludes private and special-purpose service addresses.
func PublicDestination(ip netip.Addr) bool { return publicDestination(ip.Unmap()) }

func publicDestination(ip netip.Addr) bool {
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || (ip.Is6() && !ipv6GlobalUnicast.Contains(ip)) {
		return false
	}
	return !slices.ContainsFunc(specialPurposeDestinations, func(prefix netip.Prefix) bool {
		return prefix.Contains(ip)
	})
}

func validPolicyHostname(host string) bool {
	if len(host) > 253 || !strings.Contains(host, ".") {
		return false
	}
	if _, err := netip.ParseAddr(host); err == nil {
		return false
	}
	for label := range strings.SplitSeq(host, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, c := range label {
			if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-') {
				return false
			}
		}
	}
	return true
}
