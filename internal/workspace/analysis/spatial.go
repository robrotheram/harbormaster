package analysis

import (
	"math"
	"time"
)

type rasterSpec struct {
	Width  int        `json:"width"`
	Height int        `json:"height"`
	Bounds [4]float64 `json:"bounds"`
	Domain [2]float64 `json:"domain"`
	NoData *float64   `json:"nodata,omitempty"`
}

type rasterWindow struct {
	X      int `json:"x"`
	Y      int `json:"y"`
	Width  int `json:"width"`
	Height int `json:"height"`
}

func (r rasterSpec) contains(w rasterWindow) bool {
	return w.X >= 0 && w.Y >= 0 && w.Width > 0 && w.Height > 0 && w.X <= r.Width-w.Width && w.Y <= r.Height-w.Height
}

func (g geoSpec) validRaster(types map[string]string) bool {
	cs, e := g.CoordinateSystem, g.Encoding
	xLimit, yLimit := 180.0, 85.05112878
	switch {
	case cs.Type == "projected" && cs.CRS == "EPSG:3857":
		xLimit, yLimit = 20037508.342789244, 20037508.342789244
	case cs.Type == "geographic" && cs.CRS == "EPSG:4326":
	default:
		return false
	}
	b, d := g.Bounds, g.Domain
	return b[0] >= -xLimit && b[2] <= xLimit && b[0] < b[2] &&
		b[1] >= -yLimit && b[3] <= yLimit && b[1] < b[3] &&
		d[0] < d[1] && !math.IsInf(d[1]-d[0], 0) &&
		e.X != e.Y && e.Value != e.X && e.Value != e.Y &&
		types[e.X] == "quantitative" && types[e.Y] == "quantitative" && types[e.Value] == "quantitative"
}

type timeline struct {
	Field  string   `json:"field"`
	Frames []string `json:"frames"`
}

func (t timeline) valid(columns []Column) bool {
	var previous time.Time
	for i, frame := range t.Frames {
		stamp, err := time.Parse(time.RFC3339Nano, frame)
		if err != nil || i > 0 && !stamp.After(previous) {
			return false
		}
		previous = stamp
	}
	for _, c := range columns {
		if c.Name == t.Field {
			return c.Type == "VARCHAR" || c.Type == "TIMESTAMP WITH TIME ZONE"
		}
	}
	return false
}

// Only registered specs can authorize these operations. Public preview requests
// cannot set fields on the engine query directly.
type artifactQuery struct {
	IncludeTotal bool          `json:"include_total,omitempty"`
	Raster       *rasterSpec   `json:"raster,omitempty"`
	Window       *rasterWindow `json:"window,omitempty"`
	Bins         int           `json:"bins,omitempty"`
	LogBins      bool          `json:"log_bins,omitempty"`
}
type artifactInput struct {
	IncludeTotal bool `json:"include_total"`
	Preview
	Window  *rasterWindow `json:"window"`
	Bins    *int          `json:"bins"`
	LogBins *bool         `json:"log_bins"`
	Frame   *int          `json:"frame"`
}

func (a artifact) configure(p *Preview, input artifactInput) bool {
	if input.IncludeTotal {
		if a.Type != "table" || len(input.Filters) == 0 {
			return false
		}
		p.query.IncludeTotal = true
	}
	if input.Window != nil {
		if p.query.Raster == nil || !p.query.Raster.contains(*input.Window) {
			return false
		}
		p.query.Window = input.Window
	}
	if input.Bins != nil || input.LogBins != nil {
		if p.query.Bins == 0 {
			return false
		}
		if input.Bins != nil {
			if *input.Bins < 1 || *input.Bins > 100 {
				return false
			}
			p.query.Bins = *input.Bins
		}
		if input.LogBins != nil {
			p.query.LogBins = *input.LogBins
		}
	}
	if a.Timeline == nil {
		return input.Frame == nil
	}
	index := 0
	if input.Frame != nil {
		index = *input.Frame
	}
	if index < 0 || index >= len(a.Timeline.Frames) {
		return false
	}
	p.Filters = []Filter{{Field: a.Timeline.Field, Op: "eq", Value: a.Timeline.Frames[index]}}
	return true
}
