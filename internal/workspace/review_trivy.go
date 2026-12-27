package workspace

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"agent-workbench/internal/shared"
)

const trivyVersion = "0.76.2"

// Decode an allowlist, not arbitrary scanner fields. In particular, Trivy
// includes secret matches, source lines, messages and diagnostics in reports.
type trivyReport struct {
	SchemaVersion int
	ArtifactType  string
	Trivy         struct{ Version string }
	Results       []struct {
		Target          string
		Vulnerabilities []struct {
			VulnerabilityID, PkgName, InstalledVersion, FixedVersion, Severity string
		}
		Misconfigurations []struct {
			ID, Title, Severity, Status string
			CauseMetadata               struct {
				StartLine int
				Resource  string
			}
		}
		Secrets []struct {
			RuleID, Severity string
			StartLine        int
		}
	}
}

type trivyEvidence struct {
	// Group by stable identity, then distinguish occurrences in this scan.
	groups     map[string]map[string]shared.ReviewFinding
	verified   map[string]bool
	skipped    map[string]bool
	incomplete bool
}

func (s *securityReview) scan(ctx context.Context, r securityRepository, snap *scanTree, side string) *trivyEvidence {
	if snap == nil {
		return nil
	}
	scanners := "misconfig,secret"
	cache := filepath.Join(s.dir, "cache")
	if s.dbLock != nil {
		scanners = "vuln," + scanners
		cache = s.dbLock.Name()
	}
	// The only executable is the image-pinned binary. Run outside the frozen
	// trees with a fresh environment and no inherited plugin or policy paths.
	cmd := exec.CommandContext(ctx, filepath.Join(s.tools, "trivy"), "fs",
		"--cache-dir", cache, "--scanners", scanners,
		"--offline-scan", "--skip-db-update", "--skip-java-db-update", "--skip-check-update",
		"--skip-version-check", "--disable-telemetry", "--config=", "--ignorefile=", "--secret-config", filepath.Join(s.dir, "review-secrets.yaml"),
		"--no-progress", "--parallel", "1", "--debug", "--format", "json", "--list-all-pkgs=false", snap.dir)
	cmd.Dir = s.dir
	cmd.Env = []string{"HOME=" + s.dir, "TMPDIR=" + s.dir, "PATH=/nonexistent", "GOMAXPROCS=1", "GOMEMLIMIT=96MiB"}
	out, log := shared.NewCappedOutput(4<<20), shared.NewCappedOutput(12<<20)
	cmd.Stdout, cmd.Stderr = out, log
	var report trivyReport
	if err := cmd.Run(); err != nil || out.Overflow || json.Unmarshal(out.Data, &report) != nil ||
		report.SchemaVersion != 2 || report.Trivy.Version != trivyVersion || report.ArtifactType != "filesystem" {
		s.skip(r.name, "Trivy could not finish the "+side+" scan within its limits.")
		return nil
	}
	e := &trivyEvidence{groups: make(map[string]map[string]shared.ReviewFinding), verified: map[string]bool{}, incomplete: log.Overflow}
	e.readDiagnostics(log.Data, snap.files)
	e.collect(r, snap, report)
	if e.incomplete {
		s.skip(r.name, "Some "+side+" checks or findings were incomplete.")
	}
	e.skipped = snap.skipped
	return e
}

// JSON only lists positive findings. The pinned version's diagnostic marks
// files actually examined by the secret scanner. Fail closed for binary,
// ignored, short and otherwise unchecked files, or if this format changes.
func (e *trivyEvidence) readDiagnostics(log []byte, files map[string]bool) {
	for line := range bytes.SplitSeq(log, []byte("\n")) {
		parts := bytes.SplitN(line, []byte("\t"), 4)
		if len(parts) < 3 {
			continue
		}
		switch string(parts[1]) {
		case "WARN", "ERROR":
			// Embedded checks are intentional. License detection is outside
			// the three requested scanners and often needs installed packages.
			if string(parts[2]) != "[misconfig] Falling back to embedded checks" && !bytes.Contains(parts[2], []byte("License detection is skipped")) {
				e.incomplete = true
			}
		case "DEBUG":
			if len(parts) == 4 && string(parts[2]) == "[secret] Using streaming scanner" {
				path, err := strconv.Unquote(strings.TrimPrefix(string(parts[3]), "file_path="))
				if err == nil && files[path] {
					e.verified[path] = true
				}
			}
		}
	}
}

var (
	trivyRule           = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$`)
	trivyPackage        = regexp.MustCompile(`^[a-zA-Z0-9@_][a-zA-Z0-9_@.+:/-]{0,159}$`)
	trivyPackageVersion = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._+:~-]{0,95}$`)
	trivyFix            = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._+:~, -]{0,127}$`)
	trivyTitle          = regexp.MustCompile(`^[a-zA-Z0-9'"][-a-zA-Z0-9 .,()_:/+'"]{0,139}$`)
)

func (e *trivyEvidence) collect(r securityRepository, snap *scanTree, report trivyReport) {
	for _, result := range report.Results {
		path := strings.TrimPrefix(result.Target, "./")
		display := ""
		if snap.files[path] && reviewableProjectPath(filepath.Join(r.rel, path)) {
			display = filepath.Join(r.rel, path)
		}
		add := func(f shared.ReviewFinding, resource string) {
			if !trivyRule.MatchString(f.Rule) || f.Line < 0 || f.Line > scanByteLimit {
				e.incomplete = true
				return
			}
			f.Repo, f.Path = r.name, display
			if display == "" {
				f.Line = 0
			}
			f.Severity = map[string]string{"CRITICAL": "Critical", "HIGH": "High", "MEDIUM": "Medium", "LOW": "Low"}[f.Severity]
			if f.Severity == "" {
				f.Severity = "Unknown"
			}
			group := scanID(f.Repo, path, f.Type, f.Rule, resource)
			if e.groups[group] == nil {
				e.groups[group] = make(map[string]shared.ReviewFinding)
			}
			e.groups[group][scanID(group, strconv.Itoa(f.Line), f.Version)] = f
		}
		for _, v := range result.Vulnerabilities {
			if !trivyPackage.MatchString(v.PkgName) {
				e.incomplete = true
				continue
			}
			f := shared.ReviewFinding{Type: "Dependency", Rule: v.VulnerabilityID, Name: v.PkgName, Severity: v.Severity}
			if trivyPackageVersion.MatchString(v.InstalledVersion) {
				f.Version = v.InstalledVersion
			}
			if trivyFix.MatchString(v.FixedVersion) {
				f.Fix = v.FixedVersion
			}
			add(f, v.PkgName)
		}
		for _, v := range result.Misconfigurations {
			if v.Status != "FAIL" {
				continue
			}
			title := v.ID
			if trivyTitle.MatchString(v.Title) {
				title = v.Title
			}
			add(shared.ReviewFinding{Type: "Configuration", Rule: v.ID, Name: title, Severity: v.Severity, Line: v.CauseMetadata.StartLine}, v.CauseMetadata.Resource)
		}
		for _, v := range result.Secrets {
			delete(e.verified, path)
			if display == "" {
				e.incomplete = true
			}
			add(shared.ReviewFinding{Type: "Secret", Rule: v.RuleID, Name: "Suspected secret", Severity: v.Severity, Line: v.StartLine}, "")
		}
	}
}

func scanID(parts ...string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join(parts, "\x00"))))
}

// A line move, version bump or severity change alone is not a new issue.
// Match singleton groups across locations. If there are several occurrences
// of the same rule/resource, keep only exact matches and report uncertainty.
func compareTrivy(before, after *trivyEvidence) []shared.ReviewFinding {
	var findings []shared.ReviewFinding
	comparable := before != nil && !before.incomplete && !after.incomplete
	for group, current := range after.groups {
		var prior map[string]shared.ReviewFinding
		if comparable {
			prior = before.groups[group]
		}
		for occurrence, f := range current {
			f.ID = group
			if len(current) > 1 || len(prior) > 1 {
				f.ID = occurrence
			}
			_, exact := prior[occurrence]
			switch {
			// An unrelated symlink or private path must not hide a new
			// warning. A skipped baseline at this path cannot prove one.
			case !comparable || f.Path == "" || before.skipped[f.Path]:
				f.Change = "Unknown"
			case len(prior) == 0:
				f.Change = "New"
			case exact || len(current) == 1 && len(prior) == 1:
				f.Change = "Existing"
			default:
				f.Change = "Unknown"
			}
			findings = append(findings, f)
		}
	}
	if comparable && len(before.skipped) == 0 && len(after.skipped) == 0 {
		for group, prior := range before.groups {
			if len(after.groups[group]) > 0 {
				continue
			}
			for occurrence, f := range prior {
				if f.Path == "" {
					continue
				}
				f.ID, f.Change = group, "Fixed"
				if len(prior) > 1 {
					f.ID = occurrence
				}
				findings = append(findings, f)
			}
		}
	}
	return findings
}
