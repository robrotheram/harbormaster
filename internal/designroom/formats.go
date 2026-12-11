package designroom

import (
	_ "embed"
	"encoding/json"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
)

//go:embed design_formats.json
var designFormatsJSON []byte

type diagramFormat struct {
	ID       string   `json:"id"`
	Label    string   `json:"label"`
	Aliases  []string `json:"aliases"`
	Headers  []string `json:"headers"`
	Lines    []string `json:"lines"`
	Guidance string   `json:"guidance,omitempty"`
}

type Template struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	Source string `json:"source"`
}

type formatCatalog struct {
	templates []Template
	byHeader  map[string]*diagramFormat
	byName    map[string]string
	request   *regexp.Regexp
}

var boardFormats = loadBoardFormats()

func loadBoardFormats() formatCatalog {
	var formats []diagramFormat
	if err := json.Unmarshal(designFormatsJSON, &formats); err != nil {
		panic(err)
	}
	c := formatCatalog{byHeader: map[string]*diagramFormat{}, byName: map[string]string{}}
	for i := range formats {
		f := &formats[i]
		c.templates = append(c.templates, Template{f.ID, f.Label, strings.Join(f.Lines, "\n")})
		c.byHeader[f.ID] = f
		for _, name := range append(slices.Clone(f.Aliases), f.ID, f.Label) {
			c.byName[strings.ToLower(strings.ReplaceAll(name, "-", " "))] = f.ID
		}
		for _, header := range f.Headers {
			c.byHeader[header] = f
			target := f.ID
			if f.ID == "C4" || strings.HasPrefix(header, "railroad-") {
				target = header
			}
			c.byName[strings.ToLower(strings.ReplaceAll(header, "-", " "))] = target
		}
	}
	for index, level := range []string{"Context", "Container", "Component", "Code", "Dynamic", "Deployment"} {
		target := "C4" + level
		if level == "Code" {
			target = "classDiagram"
		}
		c.byName["c4 "+strings.ToLower(level)] = target
		c.byName["c4"+strings.ToLower(level)] = target
		if index < 4 {
			n := strconv.Itoa(index + 1)
			c.byName["c4 l"+n], c.byName["c4 level "+n], c.byName["c4 level"+n] = target, target, target
		}
	}
	c.byName["c4 system context"] = "C4Context"
	for _, grammar := range []string{"ebnf", "abnf", "peg"} {
		c.byName[grammar+" railroad"] = "railroad-" + grammar + "-beta"
		c.byName["railroad "+grammar] = "railroad-" + grammar + "-beta"
	}
	// These are other Pele views. A conversion to one releases the original format constraint.
	for _, name := range []string{"class diagram", "classDiagram", "gantt", "pie chart", "mindmap", "mind map", "deployment diagram", "git graph", "tree view", "use case diagram", "wardley map", "sankey"} {
		c.byName[strings.ToLower(name)] = ""
	}
	// Prefer a specific view ("C4 component") over a shorter family name ("C4").
	names := make([]string, 0, len(c.byName))
	for name := range c.byName {
		names = append(names, regexp.QuoteMeta(name))
	}
	sort.Slice(names, func(i, j int) bool { return len(names[i]) > len(names[j]) })
	c.request = regexp.MustCompile(`(?:^|\b(?:as|into|to|in|using|use|want|like|need|have|draw|redraw|sketch|show|give|generate|create|render|make|provide|build|produce|convert|switch|get)\s+)(?:(?:me|us|an?|the|native|mermaid|new|simple)\s+)*(` + strings.Join(names, "|") + `)\b`)
	return c
}

var negatedRequest = regexp.MustCompile(`\b(?:not|never|don't|avoid|instead of|rather than)\s*$`)

func RequestedFormat(question string) string {
	q := strings.ToLower(strings.NewReplacer("`", "", "\"", "", "’", "'", "-", " ").Replace(question))
	q = strings.Join(strings.Fields(q), " ")
	if strings.HasPrefix(q, "replace ") || strings.Contains(q, " replace ") {
		q = strings.ReplaceAll(q, " with ", " into ")
	}
	matches := boardFormats.request.FindAllStringSubmatchIndex(q, -1)
	for i := len(matches) - 1; i >= 0; i-- {
		m := matches[i]
		name := q[m[2]:m[3]]
		if negatedRequest.MatchString(q[:m[0]]) {
			continue
		}
		// These phrases describe existing content rather than choosing a diagram.
		tail := q[m[3]:]
		if (name == "state" && strings.HasPrefix(tail, " of ")) || (name == "sequence" && strings.HasPrefix(tail, " number")) {
			continue
		}
		return boardFormats.byName[name]
	}
	return ""
}

func FormatGuidance(target, current string) string {
	f := boardFormats.byHeader[target]
	if target == "" {
		target = mermaidDirective(current)
		f = boardFormats.byHeader[target]
	}
	if f == nil {
		return ""
	}
	example := strings.Join(f.Lines, "\n")
	if f.ID == "C4" {
		return C4BoardGuidance + "\nComponent syntax example:\n" + example
	}
	if strings.HasPrefix(target, "railroad-") && target != f.ID {
		rule := `command = "approve" / "revise";`
		switch target {
		case "railroad-ebnf-beta":
			rule = `command = "approve" | "revise";`
		case "railroad-peg-beta":
			rule = `command <- "approve" / "revise";`
		}
		example = target + "\n" + rule
	}
	return strings.TrimSpace("Pele syntax for "+f.Label+". Adapt this example to the team's actual design. "+f.Guidance) + "\n" + example
}

func Templates() []Template { return slices.Clone(boardFormats.templates) }
