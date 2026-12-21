import type { BoardCard } from "@/features/delivery/board-api";
import type { Feature } from "@/features/delivery/feature-api";
import { featureClosed, linkedTasks } from "@/features/delivery/feature-queue";
import type { DesignThread } from "@/features/design-room/room-sync";
import type { WorkItem } from "./api";
import { hubActions } from "./hub-actions";
import { workStage } from "./stages";

export type HubRow = {
  key: string;
  title: string;
  workspace: string;
  workspaceId: string;
  draft: boolean;
  stage: string;
  item?: WorkItem;
  thread?: DesignThread;
  parent?: string;
  depth?: number;
  task?: string;
  agent?: string;
  owner?: string;
  feature?: Feature;
  action?: string;
  // Shared links only carry published data. They cannot supply an item to
  // the private title loader, a draft key, or a pin target.
  sharedTask?: BoardCard;
  sharedFeature?: Feature;
};

export function threadStage(item: WorkItem) {
  if (item.archived) return "archived";
  // Moving a card to In progress makes it ready to start. Only an actual
  // run should light up the Running section.
  if (item.state === "in_progress") return "queued";
  if (["dispatching", "cancel_requested"].includes(item.state))
    return "running";
  return workStage(item.state);
}

export function hubRows(
  personal: HubRow[],
  features: Feature[],
  cards: ReadonlyMap<string, BoardCard>,
  viewer: string | undefined,
  full: boolean,
  byFeature: boolean,
) {
  const byID = new Map(features.map((f) => [f.id, f]));
  const byTask = new Map<string, Feature>();
  for (const f of features)
    for (const id of f.work_ids ?? []) byTask.set(id, f);
  const mine = personal.flatMap((r) =>
    r.item && !r.item.archived ? [r.item] : [],
  );
  const actions = hubActions(features, cards, mine, viewer);
  const tracked = new Set<string>();
  const privateTasks = new Set<string>();
  for (const row of personal) {
    if (row.item) {
      privateTasks.add(row.item.id);
      row.feature = byTask.get(row.item.id);
      if (row.stage !== "archived") row.action = actions.tasks.get(row.item.id);
    } else if (row.thread?.feature_id) {
      row.feature = byID.get(row.thread.feature_id);
    }
    if (row.feature && row.stage !== "archived") tracked.add(row.feature.id);
  }
  if (!full) return personal;
  const rows = [...personal];
  for (const feature of features) {
    const action = actions.features.get(feature.id);
    const tasks = linkedTasks(feature, cards);
    const involved =
      !featureClosed(feature) &&
      viewer !== undefined &&
      (feature.owner === viewer ||
        (!!viewer &&
          (feature.reviewer === viewer ||
            tasks.some(
              ({ work, owner_id }) =>
                owner_id === viewer ||
                work?.controller_id === viewer ||
                work?.reviewer_id === viewer,
            ))));
    if (action || (byFeature && involved && !tracked.has(feature.id))) {
      rows.push({
        key: "feature:" + feature.id,
        title: feature.title,
        feature,
        sharedFeature: feature,
        workspace: "",
        workspaceId: "",
        draft: false,
        stage: "feature",
        action,
      });
    }
    if (action || involved) tracked.add(feature.id);
  }
  for (const card of cards.values()) {
    if (privateTasks.has(card.id) || card.work?.archived) continue;
    const action = actions.tasks.get(card.id);
    const feature = byTask.get(card.id);
    // The activity list contains only personal chats and assigned decisions.
    // In a feature tree, include sibling outputs so the whole scope is visible.
    if (!action && !(byFeature && feature && tracked.has(feature.id))) continue;
    if (!card.work) continue;
    rows.push({
      key: "output:" + card.id,
      title: card.title || "Task outputs",
      sharedTask: card,
      task: "#" + (card.number || card.id.slice(-7)),
      feature,
      action,
      owner: card.owner,
      workspace: "",
      workspaceId: card.work.workspace_id,
      draft: false,
      stage: threadStage(card.work),
    });
  }
  return rows;
}

export const sections = {
  attention: "Needs your attention",
  pinned: "Pinned",
  running: "Running",
  pending: "In progress",
  design: "Design",
  recent: "Recent",
  archived: "Archived",
} as const;

function activity(row: HubRow, pins: Set<string>): keyof typeof sections {
  if (row.stage === "archived") return "archived";
  if (row.action) return "attention";
  if (pins.has(row.key)) return "pinned";
  const state = (row.item ?? row.sharedTask?.work)?.state;
  if (state === "running") return "running";
  if (row.stage === "running" || state === "queued" || state === "blocked")
    return "pending";
  if (row.thread) return "design";
  return "recent";
}

export function sectionID(row: HubRow, pins: Set<string>, byFeature: boolean) {
  if (byFeature && row.feature) return "feature:" + row.feature.id;
  return activity(row, pins);
}

export function orderRows(
  rows: HubRow[],
  pins: Set<string>,
  byFeature: boolean,
) {
  const order = Object.keys(sections);
  // Stable ties preserve the user's place while title lookups and polls finish.
  const priority = (row: HubRow) => order.indexOf(activity(row, pins));
  rows.sort(
    (a, b) =>
      priority(a) - priority(b) ||
      Number(pins.has(b.key)) - Number(pins.has(a.key)),
  );
  if (byFeature) {
    // Rank features by their most urgent child. Within each feature put the
    // coordinator first, then decisions and live tasks.
    const ranks = new Map<string, number>();
    for (const { feature } of rows)
      if (feature && !ranks.has(feature.id)) ranks.set(feature.id, ranks.size);
    const rank = (row: HubRow) =>
      row.feature ? ranks.get(row.feature.id)! : ranks.size;
    rows.sort(
      (a, b) =>
        rank(a) - rank(b) ||
        Number(!!b.thread?.feature_id) - Number(!!a.thread?.feature_id),
    );
  }
  return rows;
}

// Keep the active thread and decisions in view, then take one per section
// before filling the rest of the page. Only these threads need private titles.
export function visibleRows(
  rows: HubRow[],
  limit: number,
  pins: Set<string>,
  active: string,
  byFeature: boolean,
) {
  if (rows.length <= limit) return rows;
  const selected = new Set<string>();
  const groups = new Set<string>();
  if (active && rows.some((r) => r.key === active)) selected.add(active);
  for (const row of rows) {
    if (selected.size >= limit) break;
    if (row.action) selected.add(row.key);
  }
  for (const row of rows) {
    if (selected.size >= limit) break;
    const group = sectionID(row, pins, byFeature);
    if (pins.has(row.key) || !groups.has(group)) {
      selected.add(row.key);
      groups.add(group);
    }
  }
  for (const row of rows) {
    if (selected.size >= limit) break;
    selected.add(row.key);
  }
  return rows.filter((r) => selected.has(r.key));
}

export type SectionStats = {
  count: number;
  running: number;
  personal: number;
  decisions: number;
};

export function groupRows(
  matches: HubRow[],
  shown: HubRow[],
  pins: Set<string>,
  byFeature: boolean,
) {
  const visible = new Set(shown.map((row) => row.key));
  const groups = new Map<string, { rows: HubRow[]; stats: SectionStats }>();
  for (const row of matches) {
    const id = sectionID(row, pins, byFeature);
    const group = groups.get(id) ?? {
      rows: [] as HubRow[],
      stats: { count: 0, running: 0, personal: 0, decisions: 0 },
    };
    const stats = group.stats;
    stats.count++;
    if (row.action) stats.decisions++;
    if (row.item?.state === "running") stats.personal++;
    if ((row.item ?? row.sharedTask?.work)?.state === "running")
      stats.running++;
    if (visible.has(row.key)) group.rows.push(row);
    groups.set(id, group);
  }
  return [...groups].filter(([, group]) => group.rows.length);
}
