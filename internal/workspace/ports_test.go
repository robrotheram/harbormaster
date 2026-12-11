package workspace

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"syscall"
	"testing"

	"golang.org/x/sys/unix"
)

func TestPortDiscoveryForwardAndListenerLifecycle(t *testing.T) {
	t.Parallel()
	// Keep the port bound across the listener handoff so another parallel
	// test cannot acquire the ephemeral port between close and listen.
	config := net.ListenConfig{Control: func(_, _ string, conn syscall.RawConn) error {
		var optionErr error
		if err := conn.Control(func(fd uintptr) {
			optionErr = unix.SetsockoptInt(int(fd), unix.SOL_SOCKET, unix.SO_REUSEPORT, 1)
		}); err != nil {
			return err
		}
		return optionErr
	}}
	listen := func(address string) net.Listener {
		t.Helper()
		listener, err := config.Listen(t.Context(), "tcp4", address)
		if err != nil {
			t.Fatal(err)
		}
		return listener
	}
	app := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/redirect" {
			w.Header().Set("Location", "http://"+r.Host+"/result?x=1")
			w.WriteHeader(302)
			return
		}
		fmt.Fprint(w, "detected app")
	}))
	app.Listener.Close()
	app.Listener = listen("127.0.0.1:0")
	app.Start()
	defer app.Close()
	_, p, _ := net.SplitHostPort(strings.TrimPrefix(app.URL, "http://"))
	// Discover the real fixture listener without probing other tests' HTTP servers.
	fixturePorts := func() ([]detectedPort, error) {
		ports, err := listeningPorts()
		return slices.DeleteFunc(ports, func(port detectedPort) bool { return fmt.Sprint(port.Port) != p }), err
	}
	m, err := New(Config{listListeningPorts: fixturePorts, ID: "ws_ports", HomeID: "home_test", DataDir: t.TempDir(), Token: "test-workspace-token"})
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	res := invoke(t, m.Handler(), "GET", "/v1/ports", "")
	var found struct {
		Items []detectedPort `json:"items"`
	}
	json.Unmarshal(res.Body.Bytes(), &found)
	var chosen detectedPort
	for _, port := range found.Items {
		if fmt.Sprint(port.Port) == p {
			chosen = port
		}
	}
	if chosen.Listener == "" {
		t.Fatal("HTTP listener not detected", res.Body.String())
	}
	body := fmt.Sprintf(`{"application":{"kind":"forward","directory":".","command":"","port":%d,"listener":%q},"ttl_seconds":3600,"idempotency_key":"forward-test"}`, chosen.Port, chosen.Listener)
	created := invoke(t, m.Handler(), "POST", "/v1/services", body)
	if created.Code != 201 {
		t.Fatal(created.Code, created.Body.String())
	}
	var view applicationView
	json.Unmarshal(created.Body.Bytes(), &view)
	if !view.Ready {
		t.Fatal("forward not ready")
	}
	if r := invoke(t, m.Handler(), "POST", "/v1/services", body); r.Code != 200 {
		t.Fatal("retry not idempotent", r.Code)
	}
	path := "/v1/application-proxy/" + view.ID + "/"
	if r := invoke(t, m.Handler(), "GET", path, ""); r.Code != 200 || r.Body.String() != "detected app" {
		t.Fatal("forward failed", r.Code, r.Body.String())
	}
	if r := invoke(t, m.Handler(), "GET", path+"redirect", ""); r.Code != 302 || r.Header().Get("Location") != "/result?x=1" {
		t.Fatal("redirect escaped preview", r.Code, r.Header())
	}
	// A new process on the same port must never inherit the old preview grant.
	listener := listen(app.Listener.Addr().String())
	defer listener.Close()
	app.Close()
	if r := invoke(t, m.Handler(), "GET", path, ""); r.Code != 410 {
		t.Fatal("grant followed a replaced listener", r.Code)
	}
	if r := invoke(t, m.Handler(), "POST", "/v1/services", strings.Replace(body, "forward-test", "different-key", 1)); r.Code != 409 {
		t.Fatal("stale listener admitted", r.Code)
	}
}
func TestDiscoveryExcludesManagementAndNonlocalAddresses(t *testing.T) {
	t.Parallel()
	row := func(addr string, port int) string {
		return fmt.Sprintf("0: %s:%04X 00000000:0000 0A 0 0 0 10001 0 12345\n", addr, port)
	}
	text := row("0100007F", 3000) + row("00000000", 5173) + row("0100007F", 3773) + row("0100007F", 8080) + row("0100007F", 8099) + row("0100007F", 18085) + row("0200000A", 4000)
	ports := parseListeningPorts(text, false)
	if len(ports) != 2 || ports[0].Port != 3000 || ports[1].Port != 5173 {
		t.Fatal(ports)
	}
	if got := parseListeningPorts(row("00000000000000000000000001000000", 3000), true); len(got) != 1 || got[0].Address != "[::1]:3000" {
		t.Fatal(got)
	}
}
