//go:build integration

package analysis

import (
	"encoding/binary"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const rasterJSON = `{"geometry":"raster","coordinate_system":{"type":"geographic","crs":"EPSG:4326"},"view":{"mode":"map"},"encoding":{"x":"x","y":"y","value":"band"},"width":5424,"height":5424,"bounds":[-110,20,-60,50],"domain":[0,5500],"colors":["#000000","#ffffff"],"nodata":-9999}`

func TestRasterOverviewAndWindow(t *testing.T) {
	python := duckPython(t)
	_, h := handler(t, python)
	file := filepath.Join(t.TempDir(), "grid.parquet")
	program := `
import duckdb, sys
db = duckdb.connect(config={"threads": 1})
db.execute("""COPY (
 SELECT (i%5424)::INTEGER AS x, (i//5424)::INTEGER AS y,
        CASE WHEN i = 0 THEN -9999 ELSE i%5424 END AS band
 FROM range(5424 * 5424) t(i)) TO ? (FORMAT parquet)""", [sys.argv[1]])
`
	if out, err := exec.Command(python, "-I", "-c", program, file).CombinedOutput(); err != nil {
		t.Fatalf("prepare grid: %v %s", err, out)
	}
	f, err := os.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	source := decoded[Dataset](t, call(t, h, "POST", "/results/upload?name=grid.parquet", f, 201))
	spec := `{"schema_version":"1.0","artifact_id":"band","type":"geo","title":"Band","data":{"source_type":"query_result","reference":"` + source.ID + `"},"visualization":` + rasterJSON + `}`
	for _, bad := range []string{strings.Replace(spec, "EPSG:4326", "EPSG:3857", 1), strings.Replace(spec, "0,5500", "0,0", 1), strings.Replace(spec, "-110", "-181", 1)} {
		call(t, h, "POST", "/artifacts", strings.NewReader(bad), 422)
	}
	call(t, h, "POST", "/artifacts", strings.NewReader(spec), 201)
	const route = "/artifacts/band/data"
	for _, body := range []string{`{"limit":10}`, `{"window":{"x":5423,"width":2,"height":1}}`, `{"window":{"x":-1,"width":1,"height":1}}`, `{"window":{}}`, `{"frame":0}`, `{"bins":3}`} {
		call(t, h, "POST", route, strings.NewReader(body), 400)
	}
	read := func(body string, width, height int) []byte {
		t.Helper()
		raw := call(t, h, "POST", route, strings.NewReader(body), 200)
		data := decoded[engineResult](t, raw)
		raster := decoded[struct {
			Width  int
			Height int
			Values []byte `json:"float32_le"`
		}](t, data.Raster)
		if data.Sampled || data.Truncated || data.HasMore || len(raw) > maxResponse || raster.Width != width || raster.Height != height || len(raster.Values) != width*height*4 {
			t.Fatalf("unexpected raster %d x %d, %d bytes", raster.Width, raster.Height, len(raw))
		}
		return raster.Values
	}
	value := func(b []byte, i int) float64 {
		return float64(math.Float32frombits(binary.LittleEndian.Uint32(b[i*4:])))
	}
	overview := read("{}", 384, 384)
	if math.Abs(value(overview, 0)-7.0*225/224) > 1e-5 || value(overview, 384*384-1) != 5416.5 {
		t.Fatal("incorrect overview")
	}
	window := read(`{"window":{"x":0,"y":0,"width":2,"height":2}}`, 2, 2)
	if !math.IsNaN(value(window, 0)) || value(window, 1) != 1 || value(window, 2) != 0 || value(window, 3) != 1 {
		t.Fatal("wrong pixel order or missing value")
	}
	if value(read(`{"window":{"x":5423,"y":5423,"width":1,"height":1}}`, 1, 1), 0) != 5423 {
		t.Fatal("wrong south-east pixel")
	}
}

func TestObservationQueries(t *testing.T) {
	_, h := handler(t, duckPython(t))
	input := "x,y,band,id,stamp\n0,1,0,a,2026-01-01T00:00:00Z\n0,1,1,b,2026-01-01T00:01:00Z\n1,2,10,c,2026-01-01T00:01:00Z\n1,3,100,d,2026-01-01T00:01:00Z\n2,4,,e,2026-01-01T00:01:00Z\n"
	source := decoded[Dataset](t, call(t, h, "POST", "/datasets/upload?name=obs.csv", strings.NewReader(input), 201))
	register := func(id, kind, options, v string, status int) {
		t.Helper()
		spec := fmt.Sprintf(`{"schema_version":"1.0","artifact_id":"%s","type":"%s","title":"Obs","data":{"source_type":"dataset","reference":"%s"},%s"visualization":%s}`, id, kind, source.ID, options, v)
		call(t, h, "POST", "/artifacts", strings.NewReader(spec), status)
	}
	query := func(id, body string, status int) engineResult {
		t.Helper()
		return decoded[engineResult](t, call(t, h, "POST", "/artifacts/"+id+"/data", strings.NewReader(body), status))
	}
	const hist = `{"chart_type":"histogram","bins":4,"encoding":{"x":{"field":"band","type":"quantitative"}}}`
	register("energy", "chart", "", hist, 201)
	query("energy", `{"bins":101}`, 400)
	page := query("energy", "{}", 200)
	if len(page.Rows) != 4 || page.Excluded != 1 || string(page.Rows[3]) != "[75.0,100.0,1]" || string(page.Rows[1]) != "[25.0,50.0,0]" {
		t.Fatalf("bad histogram %s", page.Rows)
	}
	page = query("energy", `{"bins":2,"log_bins":true}`, 200)
	if len(page.Rows) != 2 || page.Excluded != 2 || string(page.Rows[1]) != "[10.0,100.0,2]" {
		t.Fatalf("log bins %s", page.Rows)
	}
	const timeline = `"timeline":{"field":"stamp","frames":["2026-01-01T00:00:00Z","2026-01-01T00:01:00Z"]},`
	const link = `"link":{"id":"id","group":"test","peer":"chart"},`
	const point = `{"geometry":"point","coordinate_system":{"type":"geographic","crs":"EPSG:4326"},"view":{"mode":"map"},"encoding":{"x":"x","y":"y"}}`
	register("points", "geo", timeline+link, point, 201)
	register("bad", "geo", strings.Replace(timeline, "00:00:00", "00:02:00", 1), point, 422)
	register("bad", "chart", link, hist, 422)
	register("bad", "geo", link, rasterJSON, 422)
	if page = query("points", "{}", 200); len(page.Rows) != 1 || string(page.Rows[0]) != `[0,1,"a"]` {
		t.Fatalf("bad projection %s", page.Rows)
	}
	if page = query("points", `{"frame":1}`, 200); len(page.Rows) != 4 {
		t.Fatal("frame filter failed")
	}
	query("points", `{"frame":2}`, 400)
	query("points", `{"include_total":true}`, 400)
	register("children", "table", "", `{"filterable":true,"page_size":1}`, 201)
	query("children", `{"include_total":true}`, 400)
	page = query("children", `{"filters":[{"field":"x","op":"eq","value":"1"}],"include_total":true}`, 200)
	if page.Total == nil || *page.Total != 2 || len(page.Rows) != 1 || !page.HasMore {
		t.Fatalf("wrong filtered child count or page: %+v", page)
	}
	if !strings.Contains(string(page.Rows[0]), "2026-01-01T00:01:00.000000Z") {
		t.Fatalf("missing UTC timestamp: %s", page.Rows[0])
	}
	register("frames", "geo", timeline, rasterJSON, 201)
	if page = query("frames", `{"frame":1,"window":{"x":0,"y":1,"width":1,"height":1}}`, 200); !strings.Contains(string(page.Raster), "AACAPw==") {
		t.Fatalf("wrong frame %s", page.Raster)
	}
}
