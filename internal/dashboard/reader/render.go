// Package reader prepares native reader documents from authorized dashboard data.
package reader

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/dop251/goja"
	resvg "github.com/kanrichan/resvg-go"
	"golang.org/x/image/font/gofont/gobold"
	"golang.org/x/image/font/gofont/goregular"
)

// The shared chart parser counts UTF-8 bytes, and ECharts' synchronous SVG
// backend schedules animation callbacks even with animations disabled.
const prelude = `
class TextEncoder { encode(s) { return unescape(encodeURIComponent(s)) } }
function setTimeout() { return 0 }
function clearTimeout() {}
var Intl = {NumberFormat: class {
 constructor(_, options) { this.n = options.maximumFractionDigits }
 format(n) { return String(+n.toFixed(this.n)) }
}};
`

var bundle = sync.OnceValues(func() ([]byte, error) {
	path := os.Getenv("HARBOR_READER_BUNDLE")
	if path == "" {
		path = "dashboard/artifacts/reader/server.js"
	}
	return os.ReadFile(path)
})

var program = sync.OnceValues(func() (*goja.Program, error) {
	b, err := bundle()
	if err != nil {
		return nil, err
	}
	return goja.Compile("server.js", prelude+string(b)+"\n;HarborReader.figure", false)
})

// Changing the bundle or wire format invalidates previous representations.
var Version = sync.OnceValue(func() string {
	data, _ := bundle()
	return fmt.Sprintf("reader-v1.1-%x", sha256.Sum256(data))
})

// One isolated JS runtime per figure. The only input is a string argument.
// Serialize access to the shared WASM instance, which owns the font database.
var slot = make(chan struct{}, 1)
var engine *resvg.Context
var raster *resvg.Renderer

func figure(parent context.Context, kind, source string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(parent, 5*time.Second)
	defer cancel()
	select {
	case slot <- struct{}{}:
		defer func() { <-slot }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	p, err := program()
	if err != nil {
		return nil, err
	}
	vm := goja.New()
	vm.SetMaxCallStackSize(1024)
	stop := context.AfterFunc(ctx, func() { vm.Interrupt(ctx.Err()) })
	defer stop()
	value, err := vm.RunProgram(p)
	if err != nil {
		return nil, err
	}
	fn, ok := goja.AssertFunction(value)
	if !ok {
		return nil, errors.New("missing reader export")
	}
	result, err := fn(goja.Undefined(), vm.ToValue(kind), vm.ToValue(source))
	if err != nil {
		return nil, err
	}
	data, ok := strings.CutPrefix(result.String(), "data:image/svg+xml,")
	if !ok || len(data) > 6_000_000 {
		return nil, errors.New("invalid figure")
	}
	svg, err := url.PathUnescape(data)
	if err != nil {
		return nil, err
	}
	svgBytes, width, height, err := normalize(svg)
	if err != nil {
		return nil, err
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if raster == nil {
		engine, err = resvg.NewContext(context.Background())
		if err != nil {
			return nil, err
		}
		raster, err = engine.NewRenderer()
		if err == nil {
			err = raster.LoadFontData(goregular.TTF)
		}
		if err == nil {
			err = raster.LoadFontData(gobold.TTF)
		}
		if err == nil {
			err = raster.SetFontFamily("Go")
		}
		if err != nil {
			engine.Close()
			raster = nil
			return nil, err
		}
	}
	png, err := raster.RenderWithSize(svgBytes, width, height)
	if err != nil {
		engine.Close()
		raster = nil
	}
	return png, err
}

var fallback = regexp.MustCompile(`var\(--pele-[\w-]+,([^)]+)\)`)

// Only accept the geometry emitted by Pele and ECharts. In particular, no
// image or linked resource may reach the SVG decoder.
func normalize(svg string) ([]byte, uint32, uint32, error) {
	var out bytes.Buffer
	dec := xml.NewDecoder(strings.NewReader(svg))
	enc := xml.NewEncoder(&out)
	var width, height uint32
	var palette *strings.Replacer
	for {
		token, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, 0, 0, err
		}
		switch el := token.(type) {
		case xml.StartElement:
			el.Name.Space = ""
			switch el.Name.Local {
			case "svg", "g", "path", "rect", "circle", "ellipse", "line", "polygon", "polyline", "text", "tspan", "title", "desc", "defs", "clipPath", "linearGradient", "stop":
			case "style":
				if err := dec.Skip(); err != nil {
					return nil, 0, 0, err
				}
				continue
			default:
				return nil, 0, 0, fmt.Errorf("unsupported SVG element %s", el.Name.Local)
			}
			root := palette == nil
			if root {
				if el.Name.Local != "svg" {
					return nil, 0, 0, errors.New("expected SVG")
				}
				var w, h float64
				pairs := []string{"Geist Variable, sans-serif", "Go", "sans-serif", "Go", "monospace", "Go"}
				for _, a := range el.Attr {
					switch a.Name.Local {
					case "width":
						w, _ = strconv.ParseFloat(a.Value, 64)
					case "height":
						h, _ = strconv.ParseFloat(a.Value, 64)
					case "style":
						for field := range strings.SplitSeq(a.Value, ";") {
							k, v, ok := strings.Cut(field, ":")
							if ok && strings.HasPrefix(k, "--_") {
								pairs = append(pairs, "var("+k+")", fallback.ReplaceAllString(v, "$1"))
							}
						}
					}
				}
				if !(w >= 1 && h >= 1 && w <= 1e6 && h <= 1e6) {
					return nil, 0, 0, errors.New("invalid figure dimensions")
				}
				scale := min(1.5, 4096/w, 8192/h, math.Sqrt(4_000_000/(w*h)))
				width, height = max(1, uint32(w*scale)), max(1, uint32(h*scale))
				palette = strings.NewReplacer(pairs...)
			}
			attrs := el.Attr[:0]
			for _, a := range el.Attr {
				if a.Name.Space == "xmlns" || a.Name.Local == "href" {
					continue
				}
				if a.Name.Local == "style" || a.Name.Local == "font-family" || strings.Contains(a.Value, "var(") {
					a.Value = palette.Replace(fallback.ReplaceAllString(a.Value, "$1"))
				}
				attrs = append(attrs, a)
			}
			el.Attr = attrs
			if err := enc.EncodeToken(el); err != nil {
				return nil, 0, 0, err
			}
			if root {
				if err := enc.Flush(); err != nil {
					return nil, 0, 0, err
				}
				out.WriteString(`<rect width="100%" height="100%" fill="white"/>`)
			}
			continue
		case xml.EndElement:
			el.Name.Space = ""
			token = el
		case xml.CharData:
		default:
			continue
		}
		if err := enc.EncodeToken(token); err != nil {
			return nil, 0, 0, err
		}
	}
	if err := enc.Close(); err != nil {
		return nil, 0, 0, err
	}
	if width == 0 {
		return nil, 0, 0, errors.New("empty SVG")
	}
	return out.Bytes(), width, height, nil
}
