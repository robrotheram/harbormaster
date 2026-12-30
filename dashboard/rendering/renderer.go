// Package rendering runs the shared Harbormaster document bundle in a disposable
// headless Chromium process. It has no dashboard session or project access.
package rendering

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"time"

	"github.com/chromedp/cdproto/runtime"
	"github.com/chromedp/chromedp"
)

// Renderer takes a trusted build of rendering/desktop.tsx. BrowserPath may be
// left empty to use chromedp's local Chrome/Chromium discovery.
type Renderer struct {
	Bundle      []byte
	BrowserPath string
	// ChartWidth is the available reader width in logical pixels for ChartPNG.
	// Zero uses the report width of 880. Exports always use the report layout.
	ChartWidth int
}

type Diagram struct {
	Title  string `json:"title"`
	Source string `json:"source"`
}

// Visualization pairs an authorized worker's artifact specification and data
// page. A geo visualization can include a PNG snapshot supplied by the host.
type Visualization struct {
	WorkerID string          `json:"worker_id"`
	Spec     json.RawMessage `json:"spec"`
	Page     json.RawMessage `json:"page"`
	MapPNG   []byte          `json:"mapPNG,omitempty"`
}

type Document struct {
	Title          string             `json:"title"`
	Markdown       string             `json:"markdown"`
	Worker         string             `json:"worker,omitempty"`
	Diagrams       map[string]Diagram `json:"diagrams,omitempty"`
	Visualizations []Visualization    `json:"visualizations,omitempty"`
}

func (r Renderer) MermaidPNG(ctx context.Context, source string) ([]byte, error) {
	return r.render(ctx, "mermaid", source)
}

// ChartPNG accepts a workbench-chart specification, JSON rows or CSV.
func (r Renderer) ChartPNG(ctx context.Context, source string) ([]byte, error) {
	if r.ChartWidth != 0 && (r.ChartWidth < 240 || r.ChartWidth > 2048) {
		return nil, errors.New("chart width must be between 240 and 2048 pixels")
	}
	return r.render(ctx, "chart", source)
}

func (r Renderer) HTML(ctx context.Context, doc Document) ([]byte, error) {
	return r.render(ctx, "html", doc)
}

func (r Renderer) PDF(ctx context.Context, doc Document) ([]byte, error) {
	return r.render(ctx, "pdf", doc)
}

func (r Renderer) render(ctx context.Context, format string, input any) ([]byte, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if len(r.Bundle) == 0 {
		return nil, errors.New("missing rendering bundle")
	}
	data, err := json.Marshal(input)
	if err != nil {
		return nil, err
	}
	if len(data) > 16<<20 {
		return nil, errors.New("render input exceeds 16 MiB")
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	opts := chromedp.DefaultExecAllocatorOptions[:]
	if r.BrowserPath != "" {
		opts = append(opts, chromedp.ExecPath(r.BrowserPath))
	}
	ctx, stop := chromedp.NewExecAllocator(ctx, opts...)
	defer stop()
	ctx, closeTab := chromedp.NewContext(ctx)
	defer closeTab()
	// Only application code is evaluated. Document data travels separately
	// through the protocol, including quotes, HTML and script-like text.
	api, err := chromedp.Run(ctx, chromedp.Evaluate[*runtime.RemoteObject](string(r.Bundle)+"\n;HarborRendering"))
	if err != nil {
		return nil, err
	}
	result, err := chromedp.Run(ctx, chromedp.CallFunctionOn[string](
		"function(format, data, width) { return this.render(format, JSON.parse(data), width) }",
		func(p *runtime.CallFunctionOnParams) {
			p.ObjectID = api.ObjectID
			p.AwaitPromise = new(true)
		},
		format, string(data), r.ChartWidth))
	if err != nil {
		return nil, err
	}
	if format == "html" {
		return []byte(result), nil
	}
	return base64.StdEncoding.DecodeString(result)
}
