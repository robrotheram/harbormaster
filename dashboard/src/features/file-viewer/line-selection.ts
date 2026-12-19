import type { SelectedLineRange } from "@pierre/diffs";

type Side = "before" | "after";
export type LineReference = { side: Side; start: number; end: number };

export function lineReference(
  selection: SelectedLineRange | null,
  defaultSide: Side,
): LineReference | null {
  if (!selection || (selection.endSide && selection.endSide !== selection.side))
    return null;
  return {
    side: selection.side === "deletions" ? "before" : defaultSide,
    start: Math.min(selection.start, selection.end),
    end: Math.max(selection.start, selection.end),
  };
}

export const selectionHint =
  "Drag line numbers or Shift-click to extend. Use ↑ and ↓ to move, Shift+↑ or Shift+↓ to extend, and Esc to clear.";

// Navigate the rendered gutter so hidden lines between hunks are skipped.
export function moveSelection(
  viewer: HTMLElement,
  diff: boolean,
  current: SelectedLineRange | null,
  direction: 1 | -1,
  extend: boolean,
  toolbar?: HTMLElement | null,
) {
  const root = viewer.querySelector("diffs-container")?.shadowRoot;
  if (!root) return;
  const rows = Array.from(
    root.querySelectorAll<HTMLElement>("[data-column-number]"),
  );
  const sideOf = (row: HTMLElement) =>
    !diff
      ? undefined
      : row.dataset.lineType === "change-deletion" ||
          row.closest("[data-deletions]")
        ? ("deletions" as const)
        : ("additions" as const);
  // In Review the file toolbar sticks above the scrolling diff.
  const top = Math.max(
    viewer.getBoundingClientRect().top,
    toolbar?.getBoundingClientRect().bottom ?? 0,
  );
  let target: HTMLElement | undefined;
  if (current) {
    const index = rows.findIndex(
      (row) =>
        Number(row.dataset.columnNumber) === current.end &&
        sideOf(row) === (current.endSide ?? current.side),
    );
    if (index < 0) return;
    for (let i = index + direction; rows[i]; i += direction) {
      if (!extend || sideOf(rows[i]) === current.side) {
        target = rows[i];
        break;
      }
    }
  } else {
    target =
      rows.find((row) => row.getBoundingClientRect().bottom > top) ?? rows[0];
  }
  if (!target) return;
  const covered = toolbar && target.getBoundingClientRect().top < top;
  target.scrollIntoView({
    block: covered ? "center" : "nearest",
    inline: "nearest",
  });
  const end = Number(target.dataset.columnNumber);
  return {
    start: extend && current ? current.start : end,
    end,
    side: sideOf(target),
  };
}
