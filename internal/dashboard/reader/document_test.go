package reader

import (
	"context"
	"strings"
	"testing"
)

func TestDocumentFences(t *testing.T) {
	b := NewBatch(t.Context())
	calls := 0
	b.render = func(_ context.Context, kind, source string) ([]byte, error) {
		calls++
		return []byte(kind + source), nil
	}
	literal := "~~~~example\n~~~mermaid\nnot a diagram\n~~~\n~~~~\n"
	missing := "~~~harbormaster-diagram\nother/id\n~~~\n"
	end := "~~~mermaid\nincomplete"
	doc := b.Prepare(literal+"  ~~~mermaid\r\nA-->B\r\n  ~~~\r\n~~~workbench-chart\na,b\n~~~\n~~~harbormaster-diagram\np/id\n~~~\n"+missing+end, map[string]string{"p/id": "C-->D"})
	if calls != 3 || len(doc.Images) != 3 || !strings.HasPrefix(doc.Markdown, literal) || !strings.HasSuffix(doc.Markdown, missing+end) {
		t.Fatal(doc.Markdown)
	}
	for key := range doc.Images {
		if !strings.Contains(doc.Markdown, "]("+key+")") {
			t.Fatal("unreferenced image")
		}
	}
	b.remaining = 1
	src := "~~~mermaid\nA-->B\n~~~"
	if b.Prepare(src, nil).Markdown != src {
		t.Fatal("lost source of oversized diagram")
	}
}
