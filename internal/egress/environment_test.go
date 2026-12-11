package egress

import (
	"slices"
	"strings"
	"testing"
)

func TestEnvironmentBypassesOnlyConfiguredPlatformHosts(t *testing.T) {
	env := Environment([]string{"HOME=/workspace"}, "http://192.0.2.42:8080", "https://broker.internal:8443", "http://[2001:db8::1]:8080", "http://*.example.com", "http://one,two", "https://user:secret@example.com")
	values := map[string]string{}
	for _, entry := range env {
		k, v, _ := strings.Cut(entry, "=")
		values[k] = v
	}
	if values["HOME"] != "/workspace" || values["NO_PROXY"] != values["no_proxy"] {
		t.Fatal("environment was not preserved")
	}
	const proxy = "http://127.0.0.1:8099"
	for _, key := range []string{"http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY"} {
		if values[key] != proxy {
			t.Errorf("%s = %q, want %q", key, values[key], proxy)
		}
	}
	want := []string{"127.0.0.1", "localhost", "inference-gateway", "credential-broker", "192.0.2.42", "broker.internal", "2001:db8::1"}
	got := strings.Split(values["NO_PROXY"], ",")
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Errorf("NO_PROXY hosts = %q, want %q", got, want)
	}
}
