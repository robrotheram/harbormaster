package rendering_test

import (
	"bytes"
	"context"
	"errors"
	"image/png"
	"os"
	"strings"
	"testing"

	"github.com/robrotheram/harbormaster/dashboard/rendering"
)

func TestMissingBundleAndCancellation(t *testing.T) {
	var r rendering.Renderer
	if _, err := r.HTML(t.Context(), rendering.Document{}); err == nil {
		t.Fatal("accepted an empty bundle")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := r.MermaidPNG(ctx, "graph LR; A-->B"); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestDesktop(t *testing.T) {
	path := os.Getenv("RENDERING_BUNDLE")
	if path == "" {
		t.Skip("run npm run test:rendering to exercise Chromium")
	}
	bundle, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	r := rendering.Renderer{Bundle: bundle, BrowserPath: os.Getenv("RENDERING_BROWSER"), ChartWidth: 312}
	const source = "flowchart LR\nDraft --> Review"
	for _, tc := range []struct {
		name, source string
		render       func(context.Context, string) ([]byte, error)
	}{
		{"mermaid", source, r.MermaidPNG},
		{"chart", "month,items\nJan,2\nFeb,5", r.ChartPNG},
	} {
		t.Run(tc.name, func(t *testing.T) {
			b, err := tc.render(t.Context(), tc.source)
			if err != nil {
				t.Fatal(err)
			}
			img, err := png.Decode(bytes.NewReader(b))
			if err != nil {
				t.Fatal(err)
			}
			if tc.name == "chart" && img.Bounds().Dx() != 468 {
				t.Fatalf("chart did not use reader width at 1.5x scale: %v", img.Bounds())
			}
			if bounds := img.Bounds(); bounds.Dx() < 20 || bounds.Dy() < 20 || bounds.Dx()*bounds.Dy() > 4000000 {
				t.Fatal(bounds)
			}
		})
	}
	doc := rendering.Document{
		Title:  "A < B & C",
		Worker: "lab",
		Markdown: strings.Join([]string{
			"# Result",
			"|Run|Count|\n|---|---|\n|A|3|",
			"~~~harbormaster-diagram\nroom/one\n~~~",
			"~~~harbormaster-visualization\nactivity\n~~~",
			"~~~harbormaster-visualization\nother/missing\n~~~",
			"~~~harbormaster-visualization\nincomplete\n~~~",
			"~~~harbormaster-visualization\ninvalidrow\n~~~",
			"~~~harbormaster-visualization\nvalidtable\n~~~",
			"~~~mermaid\ninvalid-diagram\n~~~",
			"![Blocked](https://example.invalid/secret)",
			"<script>alert(1)</script>",
			"Closing paragraph.",
		}, "\n\n"),
		Diagrams: map[string]rendering.Diagram{"room/one": {Title: "Review flow", Source: source}},
		Visualizations: []rendering.Visualization{
			{
				WorkerID: "lab",
				Spec: []byte(`{
     "schema_version":"1.0", "artifact_id":"activity", "title":"Items", "type":"chart",
     "visualization":{"chart_type":"bar","encoding":{
       "x":{"field":"name","type":"nominal"},"y":{"field":"total","type":"quantitative"}
     }}
   }`),
				Page: []byte(`{"columns":[{"name":"name"},{"name":"total"}],"rows":[["Trial",3]]}`),
			},
			{
				WorkerID: "lab",
				Spec:     []byte(`{"schema_version":"1.0","artifact_id":"incomplete","title":"Partial","type":"table"}`),
				Page:     []byte(`{"columns":[{"name":"value"}]}`),
			},
			{
				WorkerID: "lab",
				Spec:     []byte(`{"schema_version":"1.0","artifact_id":"invalidrow","title":"Missing row","type":"table"}`),
				Page:     []byte(`{"columns":[{"name":"value"}],"rows":[null]}`),
			},
			{WorkerID: "other"}, // absent specification
			{
				WorkerID: "lab",
				Spec:     []byte(`{"schema_version":"1.0","artifact_id":"validtable","title":"Measurements","type":"table"}`),
				Page:     []byte(`{"columns":[{"name":"Reading"}],"rows":[["A & B"]]}`),
			},
		},
	}
	t.Run("HTML", func(t *testing.T) {
		b, err := r.HTML(t.Context(), doc)
		if err != nil {
			t.Fatal(err)
		}
		s := string(b)
		for _, want := range []string{"A &lt; B &amp; C", "<table>", "Review flow", `alt="Items"`, "invalid-diagram", "<caption>Measurements</caption>", "A &amp; B", "Closing paragraph.", "default-src 'none'"} {
			if !strings.Contains(s, want) {
				t.Errorf("missing %q", want)
			}
		}
		if strings.Count(s, "Data is unavailable") != 3 {
			t.Fatal("expected placeholders for missing and incomplete artifacts")
		}
		if strings.Count(s, "data:image/svg+xml,") != 2 || strings.Contains(s, "example.invalid") || strings.Contains(s, "<script") {
			t.Fatal("unexpected embedded content")
		}
	})
	t.Run("PDF", func(t *testing.T) {
		b, err := r.PDF(t.Context(), doc)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.HasPrefix(b, []byte("%PDF-")) || !bytes.Contains(b, []byte("/Subtype /Image")) || !bytes.HasSuffix(bytes.TrimSpace(b), []byte("%%EOF")) {
			t.Fatal("invalid PDF or missing rasterized diagram")
		}
	})
}
