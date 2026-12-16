export const taskTemplates = {
  "codex-task-v1": { name: "Codex", provider: "codex" },
  "claude-task-v1": { name: "Claude", provider: "claude" },
} as const;

export function taskTemplate(id?: string) {
  if (id && Object.hasOwn(taskTemplates, id))
    return taskTemplates[id as keyof typeof taskTemplates];
}
