package shared

import (
	"encoding/hex"
	"encoding/json"
	"errors"
)

// WorkerGrants carries separate bearer credentials to the worker supervisor.
type WorkerGrants struct {
	Workspace string `json:"workspace"`
	Inference string `json:"inference"`
	Broker    string `json:"broker"`
	Egress    string `json:"egress"`
	HermesMCP string `json:"hermes_mcp"`
	Matrix    string `json:"matrix"`
}

func (g WorkerGrants) Values() []string {
	return []string{g.Workspace, g.Inference, g.Broker, g.Egress, g.HermesMCP, g.Matrix}
}

func ParseWorkerGrants(raw string) (WorkerGrants, error) {
	var grants WorkerGrants
	if err := json.Unmarshal([]byte(raw), &grants); err != nil {
		return WorkerGrants{}, errors.New("invalid worker credentials")
	}
	seen := map[string]bool{}
	for _, token := range grants.Values() {
		if b, err := hex.DecodeString(token); err != nil || len(b) != 32 || seen[token] {
			return WorkerGrants{}, errors.New("invalid worker credentials")
		}
		seen[token] = true
	}
	return grants, nil
}
