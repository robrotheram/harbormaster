# Shared document rendering

The dashboard imports these TypeScript modules through `@rendering/*`. Keep application routes, credentials, worker requests, editors and controls in the dashboard. The host supplies authorized data, image handling, link handling and map snapshots. The same report components and export functions run in the desktop bundle.

## Harbor dashboard reader

Harbor uses `server.ts` through the dashboard HTTP API. The dashboard runs the shared Pele and ECharts functions in Goja and rasterizes their SVG output with resvg. FluidUI receives documents with named PNGs. This path has no browser dependency. The dashboard Dockerfile builds and installs the bundle.

From the repository root, run the following to exercise both renderers in Go after installing the dashboard dependencies.

```sh
npm --prefix dashboard run build:reader
HARBOR_READER_BUNDLE="$PWD/dashboard/artifacts/reader/server.js" go test -count=1 ./internal/dashboard/...
```

## Build and test the standalone exporter

From the Harbormaster root, use the dashboard lockfile and Go 1.27.

```sh
npm --prefix dashboard ci
npm --prefix dashboard run build:rendering
npm --prefix dashboard run test:browser:install
npm --prefix dashboard run test:rendering
```

The last command rebuilds the standalone script and runs the Go tests with Playwright's Chromium. Set `RENDERING_BROWSER` to an installed Chrome or Chromium executable to skip the browser installation. The regular dashboard build excludes the desktop entry point. Run `make check` for the source checks and bundle build.

## Use the standalone exporter from Go

The Go module is `github.com/robrotheram/harbormaster/dashboard/rendering`. For local development with sibling checkouts, create a temporary Go workspace from the Harbor root.

```sh
work=$(mktemp -d)
(cd "$work" && go work init)
export GOWORK="$work/go.work"
go work use . ../harbormaster/dashboard/rendering
go list github.com/robrotheram/harbormaster/dashboard/rendering
```

Use the Go package and script from the same revision. Copy `dashboard/artifacts/rendering/renderer.js` into the consumer's build assets and embed it as trusted application code. Never load a script or browser executable from project documents.

```go
import (
    "context"
    _ "embed"

    "github.com/robrotheram/harbormaster/dashboard/rendering"
)

//go:embed renderer.js
var bundle []byte

func export(ctx context.Context, markdown string) ([]byte, error) {
    renderer := rendering.Renderer{Bundle: bundle}
    return renderer.PDF(ctx, rendering.Document{Title: "Field notes", Markdown: markdown})
}
```

Each call starts a disposable headless Chromium process with a 30-second timeout. Chrome or Chromium must be available at runtime. Set `BrowserPath` for a specific executable. Node and a running dashboard are unnecessary at runtime. Run calls off the UI thread and cancel the context when a reader closes. Browser startup is expensive, so prefer one document export for a report with several figures.

- `MermaidPNG` uses Pele with links and images disabled. `ChartPNG` accepts a workbench chart, CSV or JSON rows. Decode the returned bytes with FluidUI's `DecodeBitmap`. Set `ChartWidth` to the reader's available width after padding (240–2048 logical pixels, default 880). Keep the Markdown source available on error.
- `HTML` and `PDF` render GitHub-flavoured Markdown, including `mermaid` and `workbench-chart` fences. Supply saved whiteboard views in `Document.Diagrams`, keyed by the exact `harbormaster-diagram` reference. Ordinary image links become alt text. The desktop renderer never fetches project images or reads local image paths.
- For `harbormaster-visualization` references, set `Worker` for unqualified IDs and pass `Visualizations` with the worker ID, artifact specification and data page as JSON. Tables use up to 25 rows. Supply `MapPNG` for geographic figures. Interactive maps and their capture stay in the dashboard. Missing data produces an inline notice.

The desktop input limit is 16 MiB of JSON including embedded snapshots. The generated script and export files stay outside source control.
