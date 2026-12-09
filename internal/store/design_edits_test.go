package store

import (
	"encoding/json"
	"strings"
	"testing"

	"agent-workbench/internal/shared"
)

func TestLegacyBoardBecomesMermaidWithoutLosingHumanChanges(t *testing.T) {
	raw := `[{"id":"app","type":"rectangle","version":4,"x":50,"y":70,"text":"Phone","cellXml":"<object id=\"app\" label=\"Phone\" owner=\"care\"><mxCell vertex=\"1\" parent=\"1\" style=\"rounded=1;html=1;\"><mxGeometry as=\"geometry\" x=\"50\" y=\"70\" width=\"130\" height=\"70\"/></mxCell></object>"},{"id":"review","type":"text","version":2,"text":"Human wording"}]`
	patch := &shared.DesignDiagram{Title: "Reporting", Nodes: []shared.DesignNode{{ID: "app", Label: "Carer <app>", Kind: "service"}, {ID: "review", Label: "Overwrite", Kind: "actor"}, {ID: "store", Label: "Visits", Kind: "store"}}, Flows: []shared.DesignFlow{{ID: "submits", From: "app", To: "store", Label: "Submit"}}, BoardVersions: map[string]int{"app": 4, "review": 1}}
	result, err := editDesignScene(raw, patch)
	if err != nil {
		t.Fatal(err)
	}
	var cells []roomElement
	if err = json.Unmarshal([]byte(result), &cells); err != nil {
		t.Fatal(err)
	}
	if len(cells) != 4 || cells[1].str("text") != "Human wording" {
		t.Fatal(result)
	}
	source := MermaidSource([]byte(result))
	for _, fragment := range []string{"node_app[\"Carer #60;app#62;\"]", "node_store[(\"Visits\")]", "node_app -->|\"Submit\"| node_store", "Human wording"} {
		if !strings.Contains(source, fragment) {
			t.Errorf("missing %q in %s", fragment, source)
		}
	}
}
