package shared

import (
	_ "embed"
	"encoding/json"
	"slices"
)

// The project MCP endpoint admits only the tools listed here.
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
