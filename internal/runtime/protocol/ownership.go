package protocol

import (
	"errors"
	"slices"

	"agent-workbench/internal/shared"
)

const (
	DevelopmentTemplate = "development-v1"
	CodexTaskTemplate   = "codex-task-v1"
	ClaudeTaskTemplate  = "claude-task-v1"
)

func TaskProvider(template string) string {
	switch template {
	case CodexTaskTemplate:
		return "codex"
	case ClaudeTaskTemplate:
		return "claude"
	}
	return ""
}

func (c RuntimeCapability) SupportsTemplate(template string) bool {
	return template == "" || template == DevelopmentTemplate || (TaskProvider(template) != "" && slices.Contains(c.TaskTemplates, template))
}

// Runtime ownership comes from the authenticated control plane, never an agent.
func NormalizeSpec(spec WorkspaceSpec, taskTemplates ...string) (WorkspaceSpec, error) {
	if spec.ProjectID == "" {
		spec.ProjectID = "default"
	}
	if spec.AgentKind == "" {
		spec.AgentKind = "codex"
	}
	if spec.TemplateID == "" {
		spec.TemplateID = DevelopmentTemplate
	}
	if spec.ConnectionMode != "" && spec.ConnectionMode != "blocked" && spec.ConnectionMode != "allowlist" && spec.ConnectionMode != "open" {
		return spec, errors.New("unsupported connection mode")
	}
	if spec.TemplateID != DevelopmentTemplate && (spec.AgentKind != "codex" || spec.ConsoleEnabled || TaskProvider(spec.TemplateID) == "" || !slices.Contains(taskTemplates, spec.TemplateID)) {
		return spec, errors.New("unsupported task template")
	}
	if !shared.ValidProjectRepositories(spec.Repositories) || !shared.ValidID(spec.ProjectID) || !shared.ValidID(spec.HomeID) || !shared.ValidAgentKind(spec.AgentKind) {
		return spec, errors.New("unsupported workspace specification")
	}
	return spec, nil
}

func HasOwnershipLabels(labels map[string]string) bool {
	return shared.ValidID(labels["workbench.project"]) && shared.ValidID(labels["workbench.home"])
}

func CheckOwnership(labels map[string]string, spec WorkspaceSpec) error {
	if !HasOwnershipLabels(labels) || labels["workbench.project"] != spec.ProjectID || labels["workbench.home"] != spec.HomeID {
		return errors.New("workspace ownership mismatch")
	}
	return nil
}
