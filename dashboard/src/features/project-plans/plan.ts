import type { BoardCard } from "@/features/delivery/board-api";
import type { WorkItem } from "@/features/work/api";

type Task = {
  title: string;
  description: string;
  kind: string;
  priority: string;
  dependencies: { task: number; mode: string }[];
};
export type Plan = { version: number; name: string; tasks: Task[] };

// Leave room for the request envelope and idempotency key.
const maxBytes = 1_000_000;
const bytes = (value: string) => new TextEncoder().encode(value).length;
const kinds: WorkItem["kind"][] = [
  "software",
  "desktop",
  "data-science",
  "research",
  "digest",
];
const invalid =
  "Choose a version 1 Harbormaster project export in JSON format.";
const tooLarge = "Choose a project file of up to 1 MB with at most 200 tasks.";

function line(value: unknown, limit: number) {
  return (
    typeof value === "string" &&
    value.trim() &&
    !/[\r\n\0]/.test(value) &&
    bytes(value) <= limit
  );
}
function validate(plan: Plan) {
  if (
    plan?.version !== 1 ||
    !line(plan.name, 80) ||
    !Array.isArray(plan.tasks) ||
    !plan.tasks.length ||
    Object.keys(plan).some((k) => !["version", "name", "tasks"].includes(k))
  )
    throw new Error(invalid);
  if (plan.tasks.length > 200 || bytes(JSON.stringify(plan)) > maxBytes)
    throw new Error(tooLarge);
  plan.tasks.forEach((t, i) => {
    if (
      !line(t?.title, 256) ||
      typeof t.description !== "string" ||
      t.description.includes("\0") ||
      bytes(t.description) > 60000 ||
      !kinds.some((kind) => kind === t.kind) ||
      !["normal", "low", "high"].includes(t.priority) ||
      !Array.isArray(t.dependencies) ||
      t.dependencies.length > 32 ||
      Object.keys(t).some(
        (k) =>
          ![
            "title",
            "description",
            "kind",
            "priority",
            "dependencies",
          ].includes(k),
      )
    )
      throw new Error(`Check the fields of task #${i + 1}.`);
    const seen = new Set<number>();
    for (const d of t.dependencies) {
      if (
        !Number.isInteger(d?.task) ||
        d.task < 1 ||
        d.task > plan.tasks.length ||
        d.task === i + 1 ||
        seen.has(d.task) ||
        !["related", "decision", "integrated"].includes(d.mode) ||
        Object.keys(d).length !== 2
      )
        throw new Error(`Check the dependencies of task #${i + 1}.`);
      seen.add(d.task);
    }
  });
  return plan;
}

export async function readPlan(file: File) {
  if (file.size > maxBytes) throw new Error(tooLarge);
  const text = await file.text();
  let plan: Plan;
  try {
    plan = JSON.parse(text);
  } catch {
    throw new Error(invalid);
  }
  return validate(plan);
}

export function exportPlan(name: string, board: BoardCard[]) {
  const cards = board
    .filter((c) => c.stage !== "archived" && c.title?.trim())
    .sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
  if (!cards.length)
    throw new Error("This project has no named, unarchived tasks to export.");
  const numbers = new Map(cards.map((c, i) => [c.id, i + 1]));
  // Only copy planning fields. In particular, never serialize a work item or a sync source.
  const tasks = cards.map((c) => ({
    title: c.title!,
    description: c.description ?? "",
    kind: c.work.kind,
    priority: c.priority || "normal",
    dependencies: (c.dependencies ?? []).map((id) => {
      const task = numbers.get(id);
      if (!task)
        throw new Error(
          `“${c.title}” links to a task outside this export. Check its dependencies before exporting.`,
        );
      return {
        task,
        mode:
          c.dependency_modes?.[id] ??
          (c.require_dependencies ? "decision" : "related"),
      };
    }),
  }));
  return validate({ version: 1, name, tasks });
}

export function downloadPlan(plan: Plan) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(plan)], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download =
    (plan.name.replace(/[^\p{L}\p{N}_-]+/gu, "-") || "project") +
    ".project.json";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
