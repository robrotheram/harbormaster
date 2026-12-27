import type { BoardCard } from "@/features/delivery/board-api";
import { reviewRoute } from "@/features/delivery/feature-queue";
import type { Workspace } from "@/shared/types";
import type { AgentModel, Attempt, WorkItem } from "./api";

// Audit access belongs to the separate admin reader. Standard task
// screens never use it to fetch private instructions or agent messages.
export function outputsOnlyFor(value?: Pick<WorkItem, "chat_access">) {
  return value?.chat_access === "outputs" || value?.chat_access === "audit";
}

export function isEmptyThread(item: WorkItem) {
  return (
    item.state === "draft" &&
    !item.latest_attempt_id &&
    !item.specification_path &&
    !!item.workspace_id
  );
}

// An unstarted task on the board has no evidence to review. A shared task
// never opens a private conversation, even for a project administrator.
export function linkedTaskTarget(card: BoardCard) {
  const { work, id } = card;
  const shared = outputsOnlyFor(work);
  const planned =
    !work.latest_attempt_id &&
    (shared || (!work.workspace_id && !work.specification_path));
  if (planned)
    return {
      section: "team",
      search: { work: id },
      label: "Task details",
    } as const;
  if (shared)
    return {
      section: "work",
      search: reviewRoute(card),
      label: "Shared outputs",
    } as const;
  return { section: "work", search: { work: id }, label: "Your chat" } as const;
}

type Worker = Pick<
  Workspace,
  "id" | "project_id" | "name" | "shared" | "project_agent" | "agent_kind"
>;

function workerName(
  worker: Worker | undefined,
  id: string,
  automatic?: boolean,
) {
  if (worker?.name?.trim()) return worker.name.trim();
  if (worker?.project_agent || automatic) return "Project Agent";
  if (worker?.shared) return "Shared worker";
  return id ? "Worker #" + id.slice(-7) : "No worker yet";
}

function agentName(item: Partial<AgentModel>, worker?: Worker) {
  const provider = item.provider || worker?.agent_kind;
  const name =
    provider === "t3"
      ? "T3"
      : provider && provider[0].toUpperCase() + provider.slice(1);
  return [name, item.model].filter(Boolean).join(" ") || "Worker default";
}

// The item describes the latest run. Older output must keep the worker and
// model recorded on that attempt, even when the controller has moved on.
export function threadContext(
  item: WorkItem,
  worker?: Worker,
  taskNumber?: number,
  attempt?: Attempt & Partial<AgentModel>,
) {
  const run = attempt?.work_item_id === item.id ? attempt : undefined;
  const latest = !run || run.id === item.latest_attempt_id;
  const agent = run && (!latest || run.provider || run.model) ? run : item;
  const id = run?.workspace_id ?? item.workspace_id;
  const current =
    worker?.project_id === item.project_id && worker.id === id
      ? worker
      : undefined;
  return {
    workspace: workerName(current, id, latest && item.automatic_worker),
    agent: agentName(agent, current),
    task: "#" + (taskNumber || item.id.slice(-7)),
  };
}

// Always show explicit overrides, including when an older run pinned on
// screen happens to be on the selected worker.
export function nextThreadWorker(
  item: WorkItem,
  shownWorker: string,
  executionWorker?: Worker,
  destination?: string,
) {
  const target =
    executionWorker?.project_id === item.project_id
      ? executionWorker
      : undefined;
  if (destination && target?.id !== destination)
    return "Selected worker unavailable";
  const id = target?.id || (item.automatic_worker ? "" : item.workspace_id);
  if (!destination && id === shownWorker) return;
  return (
    "Next message goes to " +
    workerName(target, id, !destination && item.automatic_worker)
  );
}
