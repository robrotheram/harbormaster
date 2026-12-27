package workspace

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"agent-workbench/internal/shared"
)

func trivySample(t *testing.T, repo, results string) *trivyEvidence {
	t.Helper()
	var report trivyReport
	if err := json.Unmarshal([]byte(`{"Results":[`+results+`]}`), &report); err != nil {
		t.Fatal(err)
	}
	e := &trivyEvidence{groups: map[string]map[string]shared.ReviewFinding{}, verified: map[string]bool{"app.go": true}}
	snap := &scanTree{files: map[string]bool{"app.go": true, "requirements.txt": true, "Dockerfile": true}}
	e.collect(securityRepository{name: repo, rel: repo}, snap, report)
	return e
}

func TestTrivyComparisonRedactsAndNormalizesEvidence(t *testing.T) {
	t.Parallel()
	base := trivySample(t, "web", `
	{"Target":"Dockerfile","Misconfigurations":[{"ID":"DS-0002","Severity":"HIGH","Status":"FAIL","Title":"Use non-root user","CauseMetadata":{"StartLine":1,"Resource":"server"}}]},
	{"Target":"app.go","Secrets":[{"RuleID":"suspected","StartLine":2,"Severity":"HIGH","Match":"private-value"}]}
	`)
	after := trivySample(t, "web", `
	{"Target":"requirements.txt","Vulnerabilities":[{"PkgName":"example-parser","InstalledVersion":"1.0","FixedVersion":"1.1, 2.0","Severity":"CRITICAL","VulnerabilityID":"CVE-2020-1000"},{"PkgName":"example-parser","InstalledVersion":"1.0","FixedVersion":"1.1, 2.0","Severity":"CRITICAL","VulnerabilityID":"CVE-2020-1000"}]},
	{"Target":"app.go","Secrets":[{"RuleID":"suspected","StartLine":12,"Severity":"HIGH","Match":"private-value","Title":"private-value","Code":{"Lines":[{"Content":"private-value"}]}},{"RuleID":"new-rule","StartLine":1,"Severity":"MEDIUM","Match":"private-value"}]},
	{"Target":"../private-value","Misconfigurations":[{"ID":"DS-0001","Severity":"LOW","Status":"FAIL","Title":"Use a pinned version","Message":"private-value","CauseMetadata":{"Resource":"private-value","StartLine":2}}]}
	`)
	findings := compareTrivy(base, after)
	data, err := json.Marshal(findings)
	if err != nil || len(findings) != 5 || strings.Contains(string(data), "private-value") || after.verified["app.go"] {
		t.Fatal("expected five sanitized occurrences and withheld secret file")
	}
	seen := map[string]bool{}
	for _, f := range findings {
		if f.Repo != "web" || len(f.ID) != 64 || seen[f.ID] {
			t.Fatal(f)
		}
		seen[f.ID] = true
		switch f.Rule {
		case "CVE-2020-1000":
			if f.Change != "New" || f.Type != "Dependency" || f.Severity != "Critical" || f.Name != "example-parser" || f.Version != "1.0" || f.Fix != "1.1, 2.0" {
				t.Fatal(f)
			}
		case "DS-0002":
			if f.Change != "Fixed" || f.Path != "web/Dockerfile" || f.Line != 1 || f.Type != "Configuration" {
				t.Fatal(f)
			}
		case "DS-0001":
			if f.Change != "Unknown" || f.Path != "" || f.Line != 0 {
				t.Fatal(f)
			}
		case "suspected":
			if f.Change != "Existing" || f.Line != 12 || f.Path != "web/app.go" || f.Name != "Suspected secret" {
				t.Fatal(f)
			}
			// A returned finding has the same ID as its earlier fixed row.
			if earlier := compareTrivy(base, trivySample(t, "web", "")); !slices.ContainsFunc(earlier, func(old shared.ReviewFinding) bool { return old.ID == f.ID && old.Change == "Fixed" }) {
				t.Fatal(earlier)
			}
		case "new-rule":
			if f.Change != "New" || f.Type != "Secret" || f.Line != 1 || f.Severity != "Medium" {
				t.Fatal(f)
			}
		default:
			t.Fatal(f)
		}
	}
	after.incomplete = true
	for _, prior := range []*trivyEvidence{nil, base} {
		got := compareTrivy(prior, after)
		if len(got) != 4 || slices.ContainsFunc(got, func(f shared.ReviewFinding) bool { return f.Change != "Unknown" }) {
			t.Fatal("incomplete comparison must not imply a fix", got)
		}
	}
}

func TestTrivyAmbiguousOccurrencesAndRepositories(t *testing.T) {
	t.Parallel()
	const results = `{"Target":"app.go","Secrets":[{"RuleID":"key","Severity":"MEDIUM","StartLine":5},{"RuleID":"key","Severity":"MEDIUM","StartLine":6}]}`
	after := trivySample(t, "web", results)
	base := trivySample(t, "web", strings.Replace(results, `"StartLine":6`, `"StartLine":1`, 1))
	got := compareTrivy(base, after)
	if len(got) != 2 || got[0].ID == got[1].ID {
		t.Fatal(got)
	}
	for _, f := range got {
		if f.Line == 5 && f.Change != "Existing" || f.Line == 6 && f.Change != "Unknown" {
			t.Fatal(got)
		}
	}
	for _, f := range compareTrivy(base, trivySample(t, "other", results)) {
		if f.Repo == "other" && f.Change != "New" || f.Repo == "web" && f.Change != "Fixed" {
			t.Fatal(f)
		}
	}
	unsafe := trivySample(t, "web", `{"Target":"app.go","Secrets":[{"RuleID":"unsafe\nprivate","Severity":"HIGH","StartLine":2}]}`)
	if !unsafe.incomplete || len(unsafe.groups) > 0 || unsafe.verified["app.go"] {
		t.Fatal("unsafe secret metadata accepted")
	}
}
