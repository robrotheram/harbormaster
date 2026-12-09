import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Eye, Pencil, Save, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MarkdownEditor } from "@/features/analysis/markdown-editor";
import { reportDraft, reportMarkdown } from "@/features/analysis/report-model";
import { InsertDiagram } from "./document-diagrams";
import { DeleteAction } from "./delete-action";
import { DesignReport } from "./design-report";
import { MarkdownPreview } from "@/shared/rendered-file";
import { ErrorNotice } from "@/shared/components";
import { request } from "@/shared/http";
import { endpoint, type Room } from "./room-sync";

export type DocumentDraft = { base: number; text: string; preview: boolean };

function newDocument(room: Room) {
  return `# System design

## Purpose and scope
${room.brief?.trim() || "Describe the problem, who it affects, the intended outcome, and what is outside scope."}

## Architecture and data flows
Trace a representative request across components, dependencies and data stores.

## Decisions and alternatives
Record each decision, the alternatives considered, and the trade-off that drove the choice.

## Security and data handling
Identify sensitive data, trust boundaries, access rules and retention needs.

## Operations and recovery
Describe failure modes, how the team will detect them, and how service or data will be restored.

## Delivery and verification
Describe rollout and rollback. For each important requirement, specify a check, the expected result and where to find the evidence.

## Risks and open questions
List unresolved decisions, their impact and who can resolve them.`;
}

export function DesignPlan({
  project,
  visible,
  hasDocument,
  toolbarTarget,
  room,
  draft,
  setDraft,
  generate,
  blocked,
  busy,
  refresh,
  children,
}: {
  children: ReactNode;
  project: string;
  visible: boolean;
  hasDocument: boolean;
  toolbarTarget: HTMLElement | null;
  room: Room;
  draft: DocumentDraft | null;
  setDraft: (draft: DocumentDraft | null) => void;
  generate: () => void;
  blocked: string;
  busy: boolean;
  refresh: () => Promise<unknown>;
}) {
  const saved = room.report ?? "",
    revision = room.report_revision ?? 0;
  const [saving, setSaving] = useState(false);
  const [receipt, setReceipt] = useState<number>();
  const [error, setError] = useState<unknown>();
  const conflict =
    draft !== null && draft.base !== revision && receipt === undefined;
  useEffect(() => {
    if (receipt !== undefined && revision >= receipt) {
      setReceipt(undefined);
      setDraft(null);
    }
  }, [receipt, revision]);
  function edit(text: string) {
    setDraft({ base: revision, text, preview: false });
    setError(undefined);
  }
  async function save() {
    if (!draft) return;
    setSaving(true);
    setError(undefined);
    try {
      const result = await request<{ report_revision: number }>(
        endpoint(project) + "/report",
        { base_revision: draft.base, markdown: draft.text },
      );
      setReceipt(result.report_revision);
      await refresh();
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  }
  const locked = saving || receipt !== undefined;
  const published = hasDocument && (!!saved || revision === 0);
  const tooLong =
    draft !== null && new TextEncoder().encode(draft.text).length > 24000;
  if (!visible) return null;
  const writing = !!draft && !draft.preview;
  const narrative =
    (draft?.text ?? saved).trim() ||
    reportMarkdown("System design", room.brief?.trim() || "");
  const { title } = reportDraft(narrative, "System design.md");
  function renderToolbar(exportMenu?: ReactNode, formatting?: ReactNode) {
    if (!toolbarTarget) return null;
    return createPortal(
      <>
        {formatting && <div className="plan-formatting">{formatting}</div>}
        {!draft && !saved && (
          <Button
            size="sm"
            variant="ghost"
            disabled={!!blocked || busy}
            aria-label="Draft from room"
            title={blocked || undefined}
            onClick={generate}
          >
            <Sparkles />
            <span>
              Draft
              <span className="plan-action-context"> from room</span>
            </span>
          </Button>
        )}
        <div className="plan-toolbar-actions">
          {draft ? (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={locked}
                aria-label={
                  draft.preview ? "Write Markdown" : "Preview Markdown"
                }
                onClick={() => {
                  setDraft({ ...draft, preview: !draft.preview });
                }}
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
              {exportMenu}
              <div className="plan-save-actions">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={locked}
                  onClick={() => {
                    setDraft(null);
                    setError(undefined);
                  }}
                >
                  Cancel
                </Button>
                <Button
                  size="sm"
                  aria-label={locked ? "Saving document…" : "Save document"}
                  disabled={
                    locked ||
                    conflict ||
                    !draft.text.trim() ||
                    draft.text === saved ||
                    tooLong
                  }
                  onClick={() => {
                    void save();
                  }}
                >
                  <Save />
                  {locked ? "Saving…" : "Save"}
                </Button>
              </div>
            </>
          ) : (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  edit(saved || newDocument(room));
                }}
              >
                <Pencil />
                {saved ? "Edit Markdown" : "Write document"}
              </Button>
              {exportMenu}
              {published && (
                <DeleteAction
                  label="Delete design plan"
                  name={title}
                  description="This clears the Design plan. The project’s whiteboard diagrams and tickets are kept."
                  disabled={busy || locked}
                  remove={async () => {
                    try {
                      await request(endpoint(project) + "/report", {
                        base_revision: revision,
                        markdown: "",
                      });
                    } finally {
                      await refresh();
                    }
                  }}
                />
              )}
            </>
          )}
        </div>
      </>,
      toolbarTarget,
    );
  }
  return (
    <section
      aria-label="Design plan"
      className="design-plan"
      data-writing={writing}
    >
      <section aria-label="Design document" className="plan-document">
        {conflict && draft && (
          <div className="space-y-2">
            <p role="status">
              The shared plan changed while you were editing. Compare the saved
              version before continuing with your draft.
            </p>
            <MarkdownPreview text={saved} />
            <Button
              variant="outline"
              onClick={() => {
                setDraft({ ...draft, base: revision });
                setError(undefined);
              }}
            >
              Keep editing against this version
            </Button>
          </div>
        )}
        {tooLong && (
          <p role="alert">Shorten the plan to 24,000 bytes before saving.</p>
        )}
        {!!error && <ErrorNotice error={error} />}
        {(draft ? draft.preview : published) ? (
          <DesignReport
            source={{ path: room.project_id, worker: "" }}
            report={{
              title,
              markdown: /^\s*#\s+/u.test(narrative)
                ? narrative
                : reportMarkdown(title, narrative),
              parts: [],
            }}
            appendRemaining
            renderToolbar={renderToolbar}
          />
        ) : draft ? (
          <MarkdownEditor
            label="Design plan Markdown"
            renderInsert={(insert) => (
              <InsertDiagram insert={insert} disabled={locked} />
            )}
            renderFormatting={(formatting) =>
              renderToolbar(undefined, formatting)
            }
            disabled={locked}
            value={draft.text}
            onChange={(text) => setDraft({ ...draft, text })}
          />
        ) : (
          <>
            {renderToolbar()}
            <p className="text-sm text-muted-foreground">
              Start a design on the whiteboard or write the document here.
            </p>
          </>
        )}
      </section>
      {children}
    </section>
  );
}
