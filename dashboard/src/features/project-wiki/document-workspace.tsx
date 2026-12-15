import { Fragment, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Eye, Pencil, Save, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DocumentToolbar,
  MarkdownEditor,
} from "@/features/analysis/markdown-editor";
import {
  reportMarkdown,
  reportTitle,
  renameReport,
} from "@/features/analysis/report-model";
import { useReportParts } from "@/features/analysis/use-report-parts";
import { DesignReport } from "@/features/design-room/design-report";
import { InsertDiagram } from "@/features/design-room/document-diagrams";
import { InsertPageLink } from "./insert-page-link";
import { PageIconPicker } from "./page-icon";
import type { WikiNavigation } from "./project-wiki";
import { planPath, parentFolder } from "./wiki-tree";

function wikiLink(href: string, path: string) {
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
  path,
  title,
  markdown,
  source,
  draft,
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
  path: string;
  title: string;
  markdown: string;
  source?: string;
  draft: PageDraft | null;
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
  const { parts: visuals, preparing } = useReportParts(
    navigation.project,
    writing ? "" : markdown,
    "",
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
              {writing && (
                <div className="plan-save-actions">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={locked}
                    aria-label="Cancel"
                    title="Cancel"
                    onClick={cancel}
                  >
                    <X />
                    <span>Cancel</span>
                  </Button>
                  <Button
                    size="sm"
                    disabled={locked || !canSave || !title.trim()}
                    title={saveLabel}
                    onClick={save}
                    aria-label={
                      plan
                        ? locked
                          ? "Saving document…"
                          : "Save document"
                        : saveLabel
                    }
                  >
                    <Save />
                    <span>{saveLabel}</span>
                  </Button>
                </div>
              )}
              <Button
                className="wiki-mode-toggle"
                size="sm"
                variant="outline"
                disabled={locked}
                aria-label={
                  plan
                    ? draft.preview
                      ? "Write Markdown"
                      : "Preview Markdown"
                    : undefined
                }
                onClick={() => update({ preview: !draft.preview })}
              >
                {draft.preview ? (
                  <>
                    <Pencil /> Write
                  </>
                ) : (
                  <>
                    <Eye /> Preview
                  </>
                )}
              </Button>
            </>
          ) : (
            <>
              {actions}
              <Button
                size="sm"
                variant="outline"
                disabled={!edit}
                onClick={edit}
              >
                <Pencil />
                {editLabel}
              </Button>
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
                    <button type="button" onClick={() => focusFolder(parent)}>
                      {part}
                    </button>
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
                    value.trim() && (!creating || reportTitle(draft.text))
                      ? renameReport(draft.text, value.trim())
                      : draft.text;
                  update({ title: value, text });
                }}
              />
            ) : edit && !draft && !empty ? (
              <button
                className="wiki-rename"
                type="button"
                aria-label="Rename page"
                title="Rename page"
                onClick={() => {
                  edit();
                  requestAnimationFrame(() => titleField.current?.select());
                }}
              >
                {displayTitle}
              </button>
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
                  update({ text, title: reportTitle(text) ?? title })
                }
              />
            ) : !draft && empty ? (
              <>
                {renderToolbar()}
                {empty}
              </>
            ) : (
              <DesignReport
                project={navigation.project}
                source={{ path: source ?? path, worker: "" }}
                report={{
                  title: displayTitle,
                  markdown: reportTitle(markdown)
                    ? markdown
                    : reportMarkdown(displayTitle, markdown),
                  parts: visuals,
                }}
                preparing={preparing}
                appendRemaining={plan}
                renderToolbar={renderToolbar}
                resolveLink={(href) => wikiLink(href, path)}
              />
            )}
          </section>
          {children}
        </section>
      </div>
    </>
  );
}
