import "./viewer.css";
import { LayoutControl, WrapControl, useFileSettings } from "./controls";
import { createPortal } from "react-dom";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  canUseWASM,
  parsePatchFiles,
  parseDiffFromFile,
  type SelectedLineRange,
  type DiffLineAnnotation,
} from "@pierre/diffs";
import { File, FileDiff } from "@pierre/diffs/react";
import {
  ChevronDown,
  ChevronUp,
  MessageSquare,
  TextSelect,
  X,
} from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Button } from "@/components/ui/button";
import { sourceSectionEnds } from "@/shared/file-content";
import {
  lineReference,
  moveSelection,
  selectionHint,
  type LineReference,
} from "./line-selection";
export type { LineReference } from "./line-selection";

const gutterStyles = `
  [data-interactive-line-numbers] [data-column-number] {
    cursor: ns-resize;
    user-select: none;
  }
  [data-column-number]:is(:hover, [data-selected-line]) {
    box-shadow: inset 3px 0 var(--diffs-modified-base);
  }
`;

const displayLimit = 10000;

export function FileSource({
  path,
  content,
  wrapLines,
}: {
  path: string;
  content: string;
  wrapLines?: boolean;
}) {
  const ends = useMemo(() => sourceSectionEnds(content), [content]);
  const [section, setSection] = useState(0);
  const index = Math.min(section, Math.max(0, ends.length - 1));
  const paged = ends.length > 1;
  return (
    <>
      <FileCode
        key={index}
        path={path}
        content={content.slice(ends[index - 1] ?? 0, ends[index])}
        patch={false}
        hideLineNumbers={paged}
        wrapLines={wrapLines}
      />
      {paged && (
        <nav
          aria-label="Source sections"
          className="flex shrink-0 items-center justify-between gap-2 border-t px-3 py-1.5 text-xs"
        >
          <Button
            variant="ghost"
            size="sm"
            disabled={index === 0}
            onClick={() => setSection(index - 1)}
          >
            Previous
          </Button>
          <span aria-live="polite">
            Section {index + 1} of {ends.length}
          </span>
          <Button
            variant="ghost"
            size="sm"
            disabled={index === ends.length - 1}
            onClick={() => setSection(index + 1)}
          >
            Next
          </Button>
        </nav>
      )}
    </>
  );
}

export function FileCode({
  content,
  patch,
  original,
  path = "file.txt",
  onAsk,
  onComment,
  focusLines,
  annotations,
  diffStyle: layout,
  lineFeedback = true,
  sourceSide = "after",
  wrapLines,
  hideLineNumbers = false,
  toolbarHost,
  toolbarHeading,
}: {
  content: string;
  patch: boolean;
  original?: string;
  path?: string;
  onAsk?: (reference?: LineReference) => void;
  onComment?: (reference?: LineReference) => void;
  focusLines?: LineReference;
  annotations?: DiffLineAnnotation<ReactNode>[];
  diffStyle?: "unified" | "split";
  lineFeedback?: boolean;
  sourceSide?: LineReference["side"];
  wrapLines?: boolean;
  hideLineNumbers?: boolean;
  toolbarHost?: HTMLElement | null;
  toolbarHeading?: ReactNode;
}) {
  const lines = useMemo(() => content.split("\n"), [content]);
  const displayed = lines.slice(0, displayLimit).join("\n");
  const file = useMemo(
    () => ({ name: path, contents: displayed }),
    [path, displayed],
  );
  const diff = useMemo(() => {
    if (original !== undefined)
      return parseDiffFromFile(
        { name: path, contents: original },
        { name: path, contents: content },
      );
    if (!patch || lines.length > displayLimit) return;
    try {
      // Recorded diffs can omit the filenames while retaining unified hunks.
      const hunk = content.search(/^@@ /m);
      if (hunk < 0) return;
      const name = path.replace(/[\r\n\t]/g, "_");
      const unified = /^--- /m.test(content.slice(0, hunk))
        ? content
        : `--- a/${name}\n+++ b/${name}\n${content.slice(hunk)}`;
      const files = parsePatchFiles(unified, { throwOnError: true }).flatMap(
        (entry) => entry.files,
      );
      return files.length === 1 && files[0].hunks.length ? files[0] : undefined;
    } catch {
      // A truncated capture remains readable as raw patch text.
      return undefined;
    }
  }, [content, lines.length, patch, path, original]);
  const code = useRef<HTMLDivElement>(null);
  const [hunk, setHunk] = useState(-1);
  const settings = useFileSettings();
  const wrap = wrapLines ?? settings.wrap;
  const diffStyle = layout ?? (settings.split ? "split" : "unified");
  const [selected, setSelected] = useState<SelectedLineRange | null>(null);
  const canSelect =
    !!(onAsk || onComment) && lineFeedback && (!patch || !!diff);
  const [dark, setDark] = useState(() =>
    document.documentElement.classList.contains("dark"),
  );
  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() =>
      setDark(root.classList.contains("dark")),
    );
    observer.observe(root, { attributeFilter: ["class"] });
    setDark(root.classList.contains("dark"));
    return () => observer.disconnect();
  }, []);
  const options = useMemo(
    () => ({
      disableFileHeader: true,
      disableLineNumbers: hideLineNumbers,
      themeType: dark ? ("dark" as const) : ("light" as const),
      overflow: wrap ? ("wrap" as const) : ("scroll" as const),
      preferredHighlighter: canUseWASM()
        ? ("highlights" as const)
        : ("shiki-js" as const),
      enableLineSelection: canSelect,
      lineHoverHighlight: canSelect ? ("number" as const) : undefined,
      unsafeCSS: canSelect ? gutterStyles : undefined,
      onLineSelectionStart: setSelected,
      onLineSelectionChange: setSelected,
      onLineSelected: setSelected,
    }),
    [wrap, canSelect, dark, hideLineNumbers],
  );
  const diffOptions = useMemo(
    () => ({
      ...options,
      diffIndicators: onComment ? ("classic" as const) : undefined,
      enableGutterUtility: !!onComment,
      onGutterUtilityClick: onComment
        ? (range: SelectedLineRange) => {
            const reference = lineReference(range, "after");
            if (reference) onComment(reference);
          }
        : undefined,
      diffStyle,
      hunkSeparators: "metadata" as const,
    }),
    [options, diffStyle, onComment],
  );
  useEffect(() => {
    if (!focusLines) return;
    const { start, end, side } = focusLines;
    setSelected({
      start,
      end,
      side: side === "before" ? "deletions" : "additions",
    });
    const element = code.current?.querySelector("diffs-container");
    const root = element?.shadowRoot;
    if (!root) return;
    const reveal = () => {
      const rows = root.querySelectorAll(`[data-line="${start}"]`);
      const row = side === "before" ? rows[0] : rows[rows.length - 1];
      if (!row) return;
      row.scrollIntoView({ block: "center" });
      observer.disconnect();
    };
    const observer = new MutationObserver(reveal);
    observer.observe(root, { childList: true, subtree: true });
    reveal();
    return () => observer.disconnect();
  }, [focusLines]);
  const hunks = diff?.hunks ?? [];
  const range = lineReference(selected, diff ? "after" : sourceSide);
  const selectionLabel = range
    ? (diff ? (range.side === "before" ? "Before " : "After ") : "") +
      "L" +
      range.start +
      (range.start !== range.end ? "–" + range.end : "")
    : "Select one side";
  function navigateLines(direction: 1 | -1, extend: boolean) {
    const viewer = code.current;
    if (!viewer) return;
    const next = moveSelection(
      viewer,
      !!diff,
      selected,
      direction,
      extend,
      toolbarHost,
    );
    if (next) setSelected(next);
    viewer.focus({ preventScroll: true });
  }
  // The toolbar can be ready before syntax highlighting creates the rows.
  // Keep the latest navigation request while the diff finishes rendering.
  const targetHunk = diff?.hunks[hunk];
  useEffect(() => {
    const root = code.current?.querySelector("diffs-container")?.shadowRoot;
    if (!targetHunk || !root) return;
    const line = targetHunk.additionCount
      ? targetHunk.additionStart
      : targetHunk.deletionStart;
    const reveal = () => {
      const row = root.querySelector(`[data-line="${line}"]`);
      if (!row) return;
      row.scrollIntoView({ block: "nearest" });
      observer.disconnect();
    };
    const observer = new MutationObserver(reveal);
    observer.observe(root, { childList: true, subtree: true });
    reveal();
    return () => observer.disconnect();
  }, [targetHunk]);
  const toolbar = (
    <div className="file-code-tools">
      {toolbarHeading}
      {diff && (
        <span className="file-diff-counts">
          <span className="file-additions">
            +{hunks.reduce((total, item) => total + item.additionLines, 0)}
          </span>
          <span className="file-removals">
            −{hunks.reduce((total, item) => total + item.deletionLines, 0)}
          </span>
        </span>
      )}
      {hunks.length > 1 && (
        <div
          className="file-hunk-nav"
          role="group"
          aria-label="Diff hunk navigation"
        >
          <TooltipButton
            variant="ghost"
            size="icon-sm"
            aria-label="Previous hunk"
            disabled={hunk <= 0}
            onClick={() => setHunk((current) => Math.max(0, current - 1))}
          >
            <ChevronUp aria-hidden="true" />
          </TooltipButton>
          <span aria-live="polite">
            {hunk < 0
              ? `${hunks.length} hunks`
              : `${hunk + 1} / ${hunks.length}`}
          </span>
          <TooltipButton
            variant="ghost"
            size="icon-sm"
            aria-label="Next hunk"
            disabled={hunk >= hunks.length - 1}
            onClick={() =>
              setHunk((current) => Math.min(hunks.length - 1, current + 1))
            }
          >
            <ChevronDown aria-hidden="true" />
          </TooltipButton>
        </div>
      )}
      {diff && !layout && <LayoutControl compact />}
      {wrapLines === undefined && <WrapControl />}
      {canSelect && !selected && (
        <TooltipButton
          variant="ghost"
          size={onComment ? "icon-sm" : "sm"}
          aria-label="Select lines"
          tooltip={selectionHint}
          onClick={() => navigateLines(1, false)}
        >
          <TextSelect />
          {!onComment && "Select lines"}
        </TooltipButton>
      )}
      {canSelect && selected && (
        <div className="file-selection" data-invalid={!range}>
          <span role="status">{selectionLabel}</span>
          <TooltipButton
            variant="ghost"
            size="icon-xs"
            aria-label="Clear selection"
            tooltip="Clear selection (Esc)"
            onClick={() => {
              setSelected(null);
              code.current?.focus({ preventScroll: true });
            }}
          >
            <X aria-hidden="true" />
          </TooltipButton>
        </div>
      )}
      {onComment && (
        <TooltipButton
          variant="outline"
          size={range ? "sm" : "icon-sm"}
          className="file-ask"
          aria-label={range ? "Comment on selection" : "Comment on file"}
          disabled={!!selected && !range}
          onClick={() => onComment(range ?? undefined)}
        >
          <MessageSquare aria-hidden="true" />
          {range && <span>Comment</span>}
        </TooltipButton>
      )}
      {onAsk && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="file-ask"
          disabled={!!selected && !range}
          onClick={() => onAsk(range ?? undefined)}
        >
          <MessageSquare />
          {!range
            ? "Explain this file"
            : range.start === range.end
              ? "Explain this line"
              : "Explain selected lines"}
        </Button>
      )}
    </div>
  );
  return (
    <>
      {toolbarHost ? createPortal(toolbar, toolbarHost) : toolbar}
      {!diff && lines.length > displayLimit && (
        <p className="file-viewer-notice">
          Showing the first {displayLimit.toLocaleString()} lines.
        </p>
      )}
      <div
        ref={code}
        className="file-code"
        role="region"
        aria-label={patch ? "Git diff" : "File contents"}
        tabIndex={0}
        aria-description={canSelect ? selectionHint : undefined}
        onKeyDown={(event) => {
          if (
            !canSelect ||
            event.target !== event.currentTarget ||
            event.metaKey ||
            event.altKey ||
            event.ctrlKey
          )
            return;
          if (event.key === "Escape" && selected) setSelected(null);
          else if (event.key === "Enter" && range)
            (onComment ?? onAsk)?.(range);
          else if (
            (selected || event.shiftKey) &&
            (event.key === "ArrowDown" || event.key === "ArrowUp")
          ) {
            navigateLines(event.key === "ArrowDown" ? 1 : -1, event.shiftKey);
          } else return;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {diff ? (
          <FileDiff
            fileDiff={diff}
            lineAnnotations={annotations}
            renderAnnotation={
              annotations ? (annotation) => annotation.metadata : undefined
            }
            options={diffOptions}
            selectedLines={selected}
          />
        ) : (
          <File file={file} options={options} selectedLines={selected} />
        )}
      </div>
    </>
  );
}
