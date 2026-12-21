import { expect, it } from "vitest";
import type { BoardCard } from "@/features/delivery/board-api";
import type { Feature } from "@/features/delivery/feature-api";
import type { WorkItem } from "./api";
import {
  groupRows,
  hubRows,
  orderRows,
  sectionID,
  threadStage,
  visibleRows,
  type HubRow,
} from "./hub-model";

const task = (id: string, state: string): HubRow => {
  const item = {
    id,
    state,
    workspace_id: "orders",
    chat_access: "owner",
  } as WorkItem;
  return {
    key: "work:" + id,
    title: id,
    workspace: "Orders",
    workspaceId: "orders",
    item,
    draft: false,
    stage: threadStage(item),
  };
};
const empty = new Set<string>();

it("keeps an urgent pin in attention and distinguishes running, starting and idle work", () => {
  const pins = new Set(["work:2", "work:4"]);
  const tasks = [
    "in_progress",
    "running",
    "failed",
    "blocked",
    "completed",
    "dispatching",
  ].map((state, i) => task(String(i), state));
  const rows = orderRows(
    hubRows(tasks, [], new Map(), "maya", true, false),
    pins,
    false,
  );
  expect(rows.map((row) => [row.title, sectionID(row, pins, false)])).toEqual([
    ["2", "attention"],
    ["4", "pinned"],
    ["1", "running"],
    ["3", "pending"],
    ["5", "pending"],
    ["0", "recent"],
  ]);
  const shown = visibleRows(rows, 3, pins, "work:0", false);
  expect(shown.map((r) => r.title)).toEqual(["2", "4", "0"]);
});

it("counts the whole filtered feature even when only its private chat fits on the page", () => {
  const feature = {
    id: "checkout",
    stage: "building",
    owner: "maya",
    risk: "local",
    work_ids: ["order", "auth"],
  } as Feature;
  const shared = {
    id: "auth",
    work: {
      id: "auth",
      state: "running",
      controller_id: "sam",
      chat_access: "outputs",
    },
  } as BoardCard;
  const coordinator: HubRow = {
    key: "design:chat",
    title: "Architecture",
    workspace: "Design",
    workspaceId: "design",
    draft: false,
    stage: "design",
    thread: { id: "chat", title: "Architecture", feature_id: feature.id },
  };
  const rows = orderRows(
    hubRows(
      [task("order", "running"), coordinator],
      [feature],
      new Map([[shared.id, shared]]),
      "maya",
      true,
      true,
    ),
    empty,
    true,
  );
  const shown = visibleRows(rows, 1, empty, "", true);
  expect(shown).toEqual([coordinator]);
  expect(groupRows(rows, shown, empty, true)).toEqual([
    [
      "feature:checkout",
      {
        rows: shown,
        stats: { count: 3, running: 2, personal: 1, decisions: 0 },
      },
    ],
  ]);
  expect(rows.find((r) => r.sharedTask)?.item).toBeUndefined();
});

it("keeps unrelated team work out of both lists and assigned public links out of private rails", () => {
  const card = {
    id: "other",
    work: {
      id: "other",
      state: "awaiting_review",
      chat_access: "outputs",
      reviewer_id: "maya",
    },
  } as BoardCard;
  const cards = new Map([[card.id, card]]);
  for (const byFeature of [true, false]) {
    expect(hubRows([], [], cards, "eli", true, byFeature)).toEqual([]);
    expect(hubRows([], [], cards, "maya", false, byFeature)).toEqual([]);
    expect(hubRows([], [], cards, "maya", true, byFeature)).toMatchObject([
      { sharedTask: card, action: "Review changes", draft: false },
    ]);
  }
});
