package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"agent-workbench/internal/shared"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

func TestDesignLivePublishesCommittedSource(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	srv := httptest.NewServer(s.Handler())
	defer srv.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	path := "/v1/projects/default/design-room"
	dial := func(token string) (*websocket.Conn, *http.Response, error) {
		return websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+path+"/live", &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer " + token}, "Origin": {srv.URL}}})
	}
	s.cfg.ProjectTokens = map[string]string{"agent-token": "default"}
	if c, resp, err := dial("agent-token"); err == nil || resp == nil || resp.StatusCode != 404 {
		if c != nil {
			c.CloseNow()
		}
		t.Fatalf("project token subscription: %v %v", resp, err)
	}
	a, _, err := dial("control-token")
	if err != nil {
		t.Fatal(err)
	}
	defer a.CloseNow()
	read := func(c *websocket.Conn, want int) {
		t.Helper()
		var event struct{ Connections int }
		if err := wsjson.Read(ctx, c, &event); err != nil || event.Connections != want {
			t.Fatalf("connections=%d want=%d err=%v", event.Connections, want, err)
		}
	}
	read(a, 1)
	b, _, err := dial("control-token")
	if err != nil {
		t.Fatal(err)
	}
	defer b.CloseNow()
	read(a, 2)
	read(b, 2)
	saved := request(t, s, "POST", path, `{"revision":0,"source":"flowchart LR\n  Browser --> Lambda"}`)
	if saved.Code != 200 {
		t.Fatal(saved.Code, saved.Body.String())
	}
	read(a, 2)
	read(b, 2)
	late := request(t, s, "GET", path, "")
	if !strings.Contains(late.Body.String(), `"source":"flowchart LR\n  Browser --`) {
		t.Fatal(late.Body.String())
	}
	if r := request(t, s, "POST", path, `{"revision":0,"source":"flowchart LR\n  discarded"}`); r.Code != 409 {
		t.Fatal(r.Code)
	}
	source := "flowchart LR\n  Browser --> Lambda --> RDS"
	if _, err = s.Store.SaveDesignTurn(ctx, "default", 0, "assistant", "stale", shared.DesignReply{Source: &source, Brief: "Draft", Proposal: "Revised."}, true); err == nil {
		t.Fatal("stale agent replaced a human edit")
	}
	if _, err = s.Store.SaveDesignTurn(ctx, "default", 1, "assistant", "add RDS", shared.DesignReply{Source: &source, Brief: "Draft", Proposal: "Revised."}, true); err != nil {
		t.Fatal(err)
	}
	room, err := s.Store.DesignRoom(ctx, "default", -1)
	if err != nil || room.Revision != 2 || len(room.Turns) != 1 || room.Turns[0].Board.Status != "applied" {
		t.Fatal(room, err)
	}
	comment := request(t, s, "POST", path+"/discussion", `{"message":"Keep reviews human-led."}`)
	if comment.Code != 200 {
		t.Fatal(comment.Code, comment.Body.String())
	}
	read(a, 2)
	read(b, 2)
	room, err = s.Store.DesignRoom(ctx, "default", -1)
	if err != nil || room.Revision != 3 || len(room.Turns) != 2 || room.Turns[1].Reply != "" || room.Brief != "Draft" {
		t.Fatal(room, err)
	}

}

func TestBoardAnnotationsShareLaserAndPersistIndependentNotes(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	srv := httptest.NewServer(s.Handler())
	defer srv.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	const path = "/v1/projects/default/design-room"
	dial := func() *websocket.Conn {
		t.Helper()
		c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+path+"/live?presence=1", &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer control-token"}, "Origin": {srv.URL}}})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.CloseNow() })
		return c
	}
	type event struct {
		Connections int        `json:"connections"`
		Laser       *liveLaser `json:"laser"`
	}
	read := func(c *websocket.Conn) event {
		t.Helper()
		var e event
		if err := wsjson.Read(ctx, c, &e); err != nil {
			t.Fatal(err)
		}
		return e
	}
	alice := dial()
	read(alice)
	bob := dial()
	read(alice)
	read(bob)
	point := shared.BoardPoint{X: .5, Y: .25, Anchor: "api", U: .4, V: .7}
	if err := wsjson.Write(ctx, alice, map[string]any{"type": "laser", "point": point, "color": "#80B9DF", "author": "forged"}); err != nil {
		t.Fatal(err)
	}
	seen := read(bob).Laser
	if seen == nil || seen.Point == nil || *seen.Point != point || seen.ID == "" || seen.Author != "operator" || seen.Color != "#80b9df" {
		t.Fatalf("unexpected pointer: %+v", seen)
	}
	if err := wsjson.Write(ctx, alice, map[string]any{"type": "laser", "point": nil}); err != nil {
		t.Fatal(err)
	}
	release := read(bob).Laser
	if release == nil || release.ID != seen.ID || release.Point != nil {
		t.Fatal(release)
	}
	// Clients without a color preference still point normally.
	if err := wsjson.Write(ctx, bob, map[string]any{"type": "laser", "point": point}); err != nil {
		t.Fatal(err)
	}
	if legacy := read(alice).Laser; legacy == nil || legacy.Point == nil || legacy.Color != "" {
		t.Fatalf("unexpected legacy pointer: %+v", legacy)
	}

	create := `{"id":"note_a","version":0,"text":"Does this need review?","point":{"x":0.5,"y":0.25,"anchor":"api","u":0.4,"v":0.7}}`
	if w := humanRequest(t, s, "outsider@example.com", "POST", path+"/notes", create); w.Code != 404 {
		t.Fatal(w.Code, w.Body.String())
	}
	save := func(body string, expected int) {
		t.Helper()
		w := request(t, s, "POST", path+"/notes", body)
		if w.Code != expected {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	save(create, 200)
	if read(bob).Connections != 2 {
		t.Fatal("missing shared note notification")
	}
	save(`{"id":"note_b","version":0,"text":"","point":{"x":0.1,"y":0.8,"paper":true}}`, 200)
	save(`{"id":"note_b","version":1,"text":"Changed"}`, 200)
	save(`{"id":"note_b","version":1,"text":"Stale"}`, 409)
	save(`{"id":"note_b","version":1,"remove":true}`, 409)
	save(`{"id":"note_b","version":2,"remove":true}`, 200)
	save(`{"id":"note_c","version":0,"text":"x","point":{"x":1.5,"y":0.1}}`, 400)
	save(`{"id":"note_a","version":1,"text":"Incorrect label","label_point":{"x":-1,"y":0}}`, 400)
	save(`{"id":"note_a","version":1,"text":"Review","label_point":{"paper":true,"x":0.9,"y":0.1}}`, 200)
	save(`{"id":"note_a","version":1,"text":"Stale move","label_point":{"x":0.2,"y":0.2}}`, 409)
	save(`{"id":"note_a","version":2,"text":"  "}`, 200)
	save(`{"id":"note_a","version":3,"point":{"x":1.5,"y":0}}`, 400)
	save(`{"id":"note_a","version":3,"point":{"x":0.2,"y":0.4,"anchor":"queue","u":0.5,"v":0.5}}`, 200)
	save(`{"id":"note_a","version":3,"point":{"x":0,"y":0}}`, 409)
	save(`{"id":"note_a","version":4,"color":"not a color"}`, 400)
	save(`{"id":"note_a","version":4,"color":"#64ABDE8"}`, 400)
	save(`{"id":"note_a","version":4,"color":"#64ABDE80"}`, 200)
	save(`{"id":"note_a","version":4,"color":"#ffffff"}`, 409)
	point = shared.BoardPoint{X: .2, Y: .4, Anchor: "queue", U: .5, V: .5}
	var room struct {
		Notes    []shared.BoardNote
		Revision int
		Source   string
	}
	w := request(t, s, "GET", path+"?after=0", "")
	if err := json.Unmarshal(w.Body.Bytes(), &room); err != nil || room.Revision != 0 || len(room.Notes) != 1 || room.Notes[0].Point != point || room.Notes[0].Author != "operator" {
		t.Fatal(room, err)
	}
	label := room.Notes[0].LabelPoint
	if label == nil || *label != (shared.BoardLabelPoint{BoardPoint: shared.BoardPoint{X: .9, Y: .1, Paper: true}}) || room.Notes[0].Version != 5 || room.Notes[0].Color != "#64abde80" || room.Notes[0].Text != "" {
		t.Fatal("text edits must retain the label position", room.Notes[0])
	}
}
