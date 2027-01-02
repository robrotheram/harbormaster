import { Fragment, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Eye, Pencil, Save, X } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DocumentToolbar,
  MarkdownEditor,
} from "@/features/analysis/markdown-editor";
import { reportMarkdown, reportTitle } from "@rendering/report-model";
import { properties, renameNote, splitNote } from "./note-properties";
import { wikiReader, LinkedPages } from "./wiki-reader";
import { useReportParts } from "@/features/analysis/use-report-parts";
import { DesignReport } from "@/features/design-room/design-report";
import { InsertDiagram } from "@/features/design-room/document-diagrams";
import { InsertPageLink } from "./insert-page-link";
import { PageIconPicker } from "./page-icon";
import type { WikiNavigation } from "./project-wiki";
import { planPath, parentFolder } from "./wiki-tree";

function wikiLink(href: string, path: string, creating = false) {
  // Keep the return destination local to the reader, out of the saved Markdown.
  if (/^\?diagram=[^&#]+$/.test(href))
    return (
      href +
      "&from=document" +
      (!creating && path !== planPath
        ? "&page=" + encodeURIComponent(path)
        : "")
    );
  if (!href || /^(?:[a-z][a-z\d+.-]*:|[/?#])/i.test(href)) return href;
  try {
    const url = new URL(
      href,
      "https://wiki.invalid/" +
        path.split("/").map(encodeURIComponent).join("/"),
    );
    if (
      url.origin !== "https://wiki.invalid" ||
      !url.pathname.startsWith("/docs/") ||
      !/\.(md|markdown)$/i.test(url.pathname)
    )
      return href;
    return (
      "?" +
      new URLSearchParams({
        view: "report",
        page: decodeURIComponent(url.pathname.slice(1)),
      }) +
      url.hash
    );
  } catch {
    return href;
  }
}

export type PageDraft = { text: string; title?: string; preview: boolean };

export function DocumentWorkspace({
  navigation,
  identity,
  path,
  title,
  markdown,
  source,
  draft,
  draftChanged,
  update,
  locked,
  canSave,
  save,
  cancel,
  edit,
  editLabel,
  actions,
  remove,
  notices,
  children,
  icon,
  chooseIcon,
  creating,
  linkDisabled,
  empty,
}: {
  navigation: WikiNavigation;
  identity?: { id: string; version: string | number };
  path: string;
  title: string;
  markdown: string;
  source?: string;
  draft: PageDraft | null;
  draftChanged?: boolean;
  update: (changes: Partial<PageDraft>) => void;
  locked: boolean;
  canSave: boolean;
  save: () => void;
  cancel: () => void;
  edit?: () => void;
  editLabel: string;
  actions?: ReactNode;
  remove?: ReactNode;
  notices?: ReactNode;
  children?: ReactNode;
  icon?: string;
  chooseIcon?: (value: string) => void;
  creating?: boolean;
  linkDisabled?: boolean;
  empty?: ReactNode;
}) {
  const titleField = useRef<HTMLInputElement>(null);
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  const { tree, layoutState, focusFolder } = navigation;
  const plan = path === planPath;
  const writing = !!draft && !draft.preview;
  const { body, header } = splitNote(markdown);
  const { parts: visuals, preparing } = useReportParts(
    navigation.project,
    writing ? "" : body,
    "",
  );
  const transform = useMemo(
    () => wikiReader(navigation.index, navigation.project, path),
    [navigation.index, navigation.project, path],
  );
  const folder = tree.locations.get(path) ?? parentFolder(path);
  const parts = creating ? [] : folder.split("/").slice(1);
  const displayTitle = title.trim() || "Untitled page";
  const saveLabel = plan
    ? locked
      ? "Saving…"
      : "Save"
    : locked
      ? "Publishing…"
      : "Publish page";
  function renderToolbar(menu?: ReactNode, formatting?: ReactNode) {
    if (!toolbar) return null;
    return createPortal(
      <>
        <div className="plan-toolbar-actions">
          {draft ? (
            <>
              {(writing || plan) && (
                <div className="plan-save-actions">
                  {plan && !locked && (draftChanged || draft.preview) && (
                    <span
                      role="status"
                      className="flex items-center gap-1.5 text-xs font-medium whitespace-nowrap"
                    >
                      {draftChanged && (
                        <span className="size-1.5 rounded-full bg-sidebar-primary" />
                      )}
                      {draftChanged ? "Unsaved" : "No changes"}
                    </span>
                  )}
                  <TooltipButton
                    size="icon"
                    variant="ghost"
                    disabled={locked}
                    aria-label="Cancel"
                    onClick={cancel}
                  >
                    <X aria-hidden="true" />
                  </TooltipButton>
                  <Button
                    size="sm"
                    disabled={locked || !canSave || !title.trim()}
                    onClick={save}
                    aria-label={
                      plan
                        ? locked
                          ? "Saving document…"
                          : "Save document"
                        : saveLabel
                    }
                  >
                    <Save aria-hidden="true" />
                    <span>{saveLabel}</span>
                  </Button>
                </div>
              )}
              <TooltipButton
                className="wiki-mode-toggle"
                size="icon"
                variant="outline"
                disabled={locked}
                aria-label={`${draft.preview ? "Write" : "Preview"}${plan ? " Markdown" : ""}`}
                onClick={() => update({ preview: !draft.preview })}
              >
                {draft.preview ? (
                  <Pencil aria-hidden="true" />
                ) : (
                  <Eye aria-hidden="true" />
                )}
              </TooltipButton>
            </>
          ) : (
            <>
              {actions}
              <TooltipButton
                aria-label={editLabel}
                size={plan ? "sm" : "icon"}
                variant="outline"
                disabled={!edit}
                onClick={edit}
              >
                <Pencil aria-hidden="true" />
                {plan && editLabel}
              </TooltipButton>
              {menu}
              {remove}
            </>
          )}
        </div>
        {formatting && <div className="plan-formatting">{formatting}</div>}
      </>,
      toolbar,
    );
  }
  return (
    <>
      <DocumentToolbar
        target={setToolbar}
        title={
          <>
            {!draft &&
              parts.map((part, index) => {
                const parent = "docs/" + parts.slice(0, index + 1).join("/");
                return (
                  <Fragment key={parent}>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-auto shrink px-1 whitespace-normal"
                      onClick={() => focusFolder(parent)}
                    >
                      {part}
                    </Button>
                    <ChevronRight />
                  </Fragment>
                );
              })}
            <PageIconPicker
              creating={creating}
              icon={icon ?? layoutState.layout.icons?.[path] ?? ""}
              disabled={locked || layoutState.disabled}
              choose={
                chooseIcon ??
                ((value) => void layoutState.saveDetails(path, value))
              }
            />
            {writing ? (
              <Input
                ref={titleField}
                aria-label="Page title"
                placeholder="Page title"
                autoFocus={creating}
                disabled={locked}
                value={title}
                onChange={(e) => {
                  const value = e.target.value;
                  const text =
                    value.trim() && (!creating || properties(draft.text).title)
                      ? renameNote(draft.text, value.trim())
                      : draft.text;
                  update({ title: value, text });
                }}
              />
            ) : edit && !draft && !empty ? (
              <Button
                variant="ghost"
                size="sm"
                className="wiki-rename h-auto shrink whitespace-normal"
                type="button"
                aria-label={`Rename page ${displayTitle}`}
                title="Rename page"
                onClick={() => {
                  edit();
                  requestAnimationFrame(() => titleField.current?.select());
                }}
              >
                {displayTitle}
              </Button>
            ) : (
              <span
                className={draft ? "truncate" : undefined}
                title={displayTitle}
              >
                {displayTitle}
              </span>
            )}
          </>
        }
      />
      {notices}
      <div
        className="plan-document-pane"
        role="region"
        aria-label="Document pages"
        tabIndex={0}
      >
        <section
          className="design-plan"
          aria-label={plan ? "Design plan" : "Wiki page"}
          data-writing={writing}
        >
          <section
            className="plan-document"
            aria-label={plan ? "Design document" : "Page document"}
          >
            {writing ? (
              <MarkdownEditor
                project={navigation.project}
                label={plan ? "Design plan Markdown" : "Page Markdown"}
                autoFocus={!creating}
                renderFormatting={(formatting) =>
                  renderToolbar(undefined, formatting)
                }
                renderInsert={(insert) => (
                  <>
                    <InsertPageLink
                      folder={parentFolder(path)}
                      pages={tree.items}
                      locations={tree.locations}
                      icons={layoutState.layout.icons}
                      insert={(link) => insert(link, true)}
                      disabled={locked || !!linkDisabled}
                    />
                    <InsertDiagram insert={insert} disabled={locked} />
                  </>
                )}
                disabled={locked}
                value={draft.text}
                onChange={(text) =>
                  update({ text, title: properties(text).title ?? title })
                }
              />
            ) : !draft && empty ? (
              <>
                {!plan && renderToolbar()}
                {empty}
              </>
            ) : (
              <DesignReport
                project={navigation.project}
                source={{ path: source ?? path, worker: "" }}
                report={{
                  title: displayTitle,
                  markdown: reportTitle(body)
                    ? body
                    : reportMarkdown(displayTitle, body),
                  parts: visuals,
                }}
                frontmatter={header}
                identity={identity}
                transform={transform}
                afterContent={
                  !draft && (
                    <LinkedPages
                      path={path}
                      index={navigation.index}
                      search={navigation.search}
                      project={navigation.project}
                    />
                  )
                }
                preparing={preparing}
                renderToolbar={renderToolbar}
                resolveLink={(href) => wikiLink(href, path, creating)}
              />
            )}
          </section>
          {children}
        </section>
      </div>
    </>
  );
}
