package reader

import (
	"bytes"
	"image/png"
	"os"
	"testing"
)

func TestFigures(t *testing.T) {
	if os.Getenv("HARBOR_READER_BUNDLE") == "" {
		t.Skip("build the server bundle and set HARBOR_READER_BUNDLE")
	}
	for kind, source := range map[string]string{"mermaid": "flowchart LR\nDraft --> Review", "workbench-chart": "month,items\nJan,2\nFeb,5"} {
		data, err := figure(t.Context(), kind, source)
		if err != nil {
			t.Fatal(kind, err)
		}
		im, err := png.Decode(bytes.NewReader(data))
		if err != nil || im.Bounds().Dx() < 100 {
			t.Fatal(kind, err)
		}
	}
}

func TestC4Container(t *testing.T) {
	if os.Getenv("HARBOR_READER_BUNDLE") == "" {
		t.Skip("set HARBOR_READER_BUNDLE to test the dashboard bundle")
	}
	doc := NewBatch(t.Context()).Diagram(`C4Container
 title Example
 Person(user, "Reader", "Views a report")
 System_Boundary(system, "Platform") {
   Container(app, "Report service", "Go", "Renders diagrams")
   ContainerDb(db, "Reports", "SQL", "Stores the source")
 }
 Rel(user, app, "Opens")
 Rel(app, db, "Reads")`)
	if len(doc.Images) != 1 {
		t.Fatal("C4 appeared as source")
	}
	for _, data := range doc.Images {
		if len(Preview(data).Images) != 1 {
			t.Fatal("image preview unavailable")
		}
	}
	if !Preview([]byte{0, 1, 2}).Binary {
		t.Fatal("binary file rendered as markdown")
	}
}
