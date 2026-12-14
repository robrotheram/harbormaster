package shared

import (
	_ "embed"
	"encoding/json"
	"io"
	"net/http"
	"slices"
)

// ProjectToolPolicy is the neutral fixed tool policy embedded by both brokers
// and installed beside the Hermes adapter. No administrative tools are admitted.
//
//go:embed project-tools.json
var projectToolPolicy []byte

var projectTools = func() []string {
	var names []string
	if json.Unmarshal(projectToolPolicy, &names) != nil {
		return nil
	}
	return names
}()

func ProjectToolAllowed(name string) bool {
	return slices.Contains(projectTools, name)
}

// ReadProjectRPC enforces the same request limit and tool policy at both
// project MCP endpoints. Forward only the object that passed validation.
func ReadProjectRPC(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 512<<10))
	if err != nil {
		http.Error(w, "invalid body", 400)
		return nil, false
	}
	rpc, err := PolicyJSON(body)
	if err != nil {
		http.Error(w, "invalid RPC", 400)
		return nil, false
	}
	switch method, _ := rpc["method"].(string); method {
	case "initialize", "notifications/initialized", "ping", "tools/list":
	case "tools/call":
		params, _ := rpc["params"].(map[string]any)
		name, _ := params["name"].(string)
		if !ProjectToolAllowed(name) {
			http.Error(w, "forbidden tool", 403)
			return nil, false
		}
	default:
		http.Error(w, "forbidden method", 403)
		return nil, false
	}
	body, err = json.Marshal(rpc)
	if err != nil {
		http.Error(w, "invalid RPC", 400)
		return nil, false
	}
	return body, true
}
