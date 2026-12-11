package docker

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestBoundedPersistentVolume(t *testing.T) {
	labels := map[string]string{"workbench.deployment": "test", "workbench.project": "project"}
	for _, tc := range []struct {
		name                                    string
		existing, legacy, wrongSize, wrongOwner bool
		wantError                               bool
	}{
		{name: "new"}, {name: "reuse", existing: true}, {name: "legacy requires offline migration", legacy: true, wantError: true},
		{name: "unbounded existing", existing: true, wrongSize: true, wantError: true}, {name: "concurrent create with different owner", wrongOwner: true, wantError: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				vol := volumeInfo{Name: "checkout-bounded", Driver: "local", Labels: labels, Options: map[string]string{"size": "1048576"}}
				if tc.wrongSize {
					vol.Options = nil
				}
				if tc.wrongOwner {
					vol.Labels = nil
				}
				switch r.URL.Path {
				case "/volumes/checkout-bounded":
					if !tc.existing {
						http.NotFound(w, r)
						return
					}
				case "/volumes/checkout":
					if !tc.legacy {
						http.NotFound(w, r)
						return
					}
				case "/volumes/create":
					var req struct {
						Driver, Name string
						DriverOpts   map[string]string
					}
					if json.NewDecoder(r.Body).Decode(&req) != nil || req.Driver != "local" || req.Name != vol.Name || req.DriverOpts["size"] != "1048576" {
						t.Error("unexpected volume options")
					}
				default:
					t.Error("unexpected request", r.URL.Path)
				}
				json.NewEncoder(w).Encode(vol)
			}))
			defer srv.Close()
			c := Controller{Docker: &Docker{Base: srv.URL, HTTP: srv.Client()}}
			name, err := c.persistentVolume(t.Context(), "checkout", labels, 1<<20)
			if (err != nil) != tc.wantError || name != "checkout-bounded" {
				t.Fatal(name, err)
			}
		})
	}
}
