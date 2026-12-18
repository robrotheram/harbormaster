// Package workerimage exposes the dependency pins used to build the worker.
package workerimage

import (
	_ "embed"
	"encoding/json"
	"errors"
)

//go:embed package.json
var manifest []byte

func CodexVersion() (string, error) {
	var tools struct {
		Dependencies map[string]string `json:"dependencies"`
	}
	if err := json.Unmarshal(manifest, &tools); err != nil {
		return "", err
	}
	version := tools.Dependencies["@openai/codex"]
	if version == "" {
		return "", errors.New("missing Codex version in workspace/package.json")
	}
	return version, nil
}
