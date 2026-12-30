package reader

import (
	"context"
	"crypto/sha256"
	"fmt"
	"strings"
)

// A document contains only named PNGs produced for its own source. Existing
// Markdown links are preserved but cannot initiate file or network requests.
type Document struct {
	Source   string            `json:"source,omitempty"`
	Binary   bool              `json:"binary,omitempty"`
	Markdown string            `json:"markdown"`
	Images   map[string][]byte `json:"images,omitempty"`
}

type Batch struct {
	context.Context
	available, remaining int
	render               func(context.Context, string, string) ([]byte, error)
	figures              map[string][]byte
}

func NewBatch(ctx context.Context) *Batch {
	return &Batch{Context: ctx, available: 32, remaining: 6 << 20, render: figure, figures: make(map[string][]byte)}
}

func (b *Batch) add(doc *Document, kind, source string) string {
	if b.available == 0 || b.remaining <= 0 || b.Err() != nil || len(source) > 262144 || (kind == "mermaid" && len(source) > 50000) {
		return ""
	}
	key := fmt.Sprintf("harbor-%x", sha256.Sum256([]byte(kind+"\x00"+source)))
	if _, ok := doc.Images[key]; !ok {
		b.available--
		data, ok := b.figures[key]
		if !ok {
			var err error
			data, err = b.render(b.Context, kind, source)
			if err != nil || len(data) == 0 || len(data) > b.remaining {
				return ""
			}
			b.figures[key] = data
		}
		if len(data) > b.remaining {
			return ""
		}
		b.remaining -= len(data)
		if doc.Images == nil {
			doc.Images = map[string][]byte{}
		}
		doc.Images[key] = data
	}
	label := "Mermaid diagram"
	if kind == "workbench-chart" {
		label = "Chart"
	}
	return "![" + label + "](" + key + ")"
}

func (b *Batch) Diagram(source string) Document {
	var doc Document
	doc.Markdown = b.add(&doc, "mermaid", source)
	if doc.Markdown == "" {
		doc.Markdown = "```mermaid\n" + source + "\n```"
	}
	return doc
}

// Track all fences, including literal examples nested in longer fences.
// An invalid or over-budget figure remains readable as its original source.
func (b *Batch) Prepare(text string, views map[string]string) Document {
	doc := Document{Markdown: text}
	var out strings.Builder
	var fence, kind string
	var start, body, copied, pos int
	for line := range strings.SplitAfterSeq(text, "\n") {
		offset := pos
		pos += len(line)
		s := strings.TrimLeft(line, " ")
		if len(line)-len(s) > 3 || len(s) < 3 || (s[0] != '`' && s[0] != '~') {
			continue
		}
		rest := strings.TrimLeft(s, s[:1])
		n := len(s) - len(rest)
		if n < 3 {
			continue
		}
		if fence == "" {
			fence, start, body, kind = s[:n], offset, pos, ""
			if fields := strings.Fields(rest); len(fields) > 0 {
				kind = strings.ToLower(fields[0])
			}
			continue
		}
		if !strings.HasPrefix(s, fence) || strings.TrimSpace(rest) != "" {
			continue
		}
		fence = ""
		source := text[body:offset]
		if kind == "harbormaster-diagram" {
			source = views[strings.TrimSpace(source)]
			if source == "" {
				continue
			}
			kind = "mermaid"
		}
		if kind != "mermaid" && kind != "workbench-chart" {
			continue
		}
		if marker := b.add(&doc, kind, source); marker != "" {
			out.WriteString(text[copied:start])
			out.WriteString("\n" + marker + "\n\n")
			copied = pos
		}
	}
	if copied != 0 {
		out.WriteString(text[copied:])
		doc.Markdown = out.String()
	}
	return doc
}
