package shared

import (
	"strings"
	"testing"
)

func TestConnectionPolicyBoundsAndExactMatching(t *testing.T) {
	p := ConnectionPolicy{Mode: "allowlist", Destinations: []string{"github.com:443", "registry.npmjs.org:443", "[2001:db8::1]:8443"}}
	if !p.Valid() || !p.Allows("github.com:443") || p.Allows("github.com.evil.test:443") || p.Allows("github.com:80") {
		t.Fatal("allowlist matching failed")
	}
	for _, d := range []string{"https://github.com", "*.github.com:443", "github.com:0", "github.com:65536", "github.com:0443", "github.com:443/path", "github.com.:443", "GitHub.com:443", "-bad.test:443", "github.com:443\r\nHost:evil"} {
		if ValidDestination(d) {
			t.Fatal("accepted invalid target", d)
		}
	}
	if (ConnectionPolicy{Mode: "open", Destinations: []string{"x:1"}}).Valid() {
		t.Fatal("open mode accepted ambiguous rules")
	}
	if !(ConnectionPolicy{Mode: "open"}).Allows("example.com:443") || (ConnectionPolicy{Mode: "blocked"}).Allows("github.com:443") {
		t.Fatal("mode semantics broken")
	}
}

func TestDevelopmentRegistryDestinations(t *testing.T) {
	t.Parallel()
	p := DevelopmentConnectionProfile().Policy
	if p.Mode != "allowlist" || !p.Valid() {
		t.Fatal("development must be a valid, bounded allowlist")
	}
	seen := make(map[string]bool)
	for _, dest := range p.Destinations {
		if seen[dest] || !strings.HasSuffix(dest, ":443") {
			t.Errorf("duplicate or unexpected port: %s", dest)
		}
		seen[dest] = true
	}
	for _, host := range []string{
		"github.com", "registry.npmjs.org", "registry.yarnpkg.com", "jsr.io",
		"pypi.org", "files.pythonhosted.org", "repo.anaconda.com",
		"index.crates.io", "static.crates.io", "proxy.golang.org", "sum.golang.org",
		"repo.maven.apache.org", "plugins.gradle.org", "plugins-artifacts.gradle.org",
		"api.nuget.org", "rubygems.org", "repo.packagist.org", "repo.hex.pm",
		"pub.dev", "cdn.cocoapods.org", "center2.conan.io", "cran.r-project.org",
		"pkg.julialang.org", "hackage.haskell.org", "opam.ocaml.org", "cpan.metacpan.org", "luarocks.org",
	} {
		if !p.Allows(host + ":443") {
			t.Errorf("missing registry destination %s", host)
		}
	}
	for _, dest := range []string{"pypi.org:80", "pypi.org.example.com:443", "other.crates.io:443", "storage.googleapis.com:443", "127.0.0.1:443"} {
		if p.Allows(dest) {
			t.Errorf("unexpected access to %s", dest)
		}
	}
}

func TestConnectionProfileAndWorkerBounds(t *testing.T) {
	p := ConnectionPolicy{Mode: "allowlist"}
	for i := 1; i <= MaxWorkerDestinations+1; i++ {
		p.Destinations = append(p.Destinations, "example.org:443")
		if p.ValidProfile() != (i <= 64) || p.Valid() != (i <= MaxWorkerDestinations) {
			t.Fatalf("unexpected connection limits at %d destinations", i)
		}
	}
}
