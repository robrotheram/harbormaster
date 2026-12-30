import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  FileText,
  ChartNoAxesCombined,
  Map as MapIcon,
  Table2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ReportSnippets } from "./report-snippets";
import { ErrorNotice } from "@/shared/components";
import { DataError } from "./data-state";
import { DocumentToolbar, MarkdownEditor } from "./markdown-editor";
import {
  reportDraft,
  reportReference,
  reportMarkdown,
  reportSnippet,
  type ReportDraft,
} from "@rendering/report-model";
import { useVisualizationDetails } from "./use-visualization-details";
import { useWorkerVisualizations } from "./use-worker-visualizations";

const icons = { table: Table2, chart: ChartNoAxesCombined, geo: MapIcon };

export function ReportBuilder({
  project,
  work,
  worker,
  source,
  draft,
  onChange,
  onSave,
  onCancel,
}: {
  project: string;
  work: string;
  worker: string;
  source?: { path: string; markdown: string };
  draft: ReportDraft;
  onChange: (draft: ReportDraft) => void;
  onSave: (title: string, markdown: string) => Promise<void>;
  onCancel?: () => void;
}) {
  const details = useVisualizationDetails(project);
  const catalog = useWorkerVisualizations(project, worker);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const items = (catalog.data?.items ?? []).map((item) => ({
    ...item,
    worker_id: worker,
    title:
      details.data?.titles?.find(
        (edit) =>
          edit.worker_id === worker && edit.artifact_id === item.artifact_id,
      )?.title ?? item.title,
  }));
  const findings = draft.findings ?? "";

  const canSave =
    !busy && !!draft.title.trim() && (!!findings.trim() || !!source);

  async function save() {
    if (!canSave || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const title = draft.title.trim();
      const original = source && reportDraft(source.markdown, source.path);
      const markdown =
        source && original?.title === title && original.findings === findings
          ? source.markdown
          : reportMarkdown(title, findings);
      if (new TextEncoder().encode(markdown).length > 256 * 1024)
        throw new Error("Reports can contain up to 256 KiB of Markdown.");
      await onSave(title, markdown);
    } catch (cause) {
      setError(cause);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <form
      className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-auto"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h2 className="sr-only">{source ? "Edit report" : "New report"}</h2>
      <MarkdownEditor
        project={project}
        value={findings}
        disabled={busy}
        onChange={(findings) => onChange({ ...draft, findings })}
        renderFormatting={(formatting) => (
          <>
            <DocumentToolbar
              title={
                <>
                  <FileText className="shrink-0" />
                  <Input
                    aria-label="Report title"
                    placeholder="Report title"
                    value={draft.title}
                    maxLength={200}
                    required
                    disabled={busy}
                    onChange={(event) =>
                      onChange({ ...draft, title: event.target.value })
                    }
                  />
                </>
              }
            >
              <div className="plan-formatting">{formatting}</div>
              <div className="plan-toolbar-actions">
                {onCancel && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={onCancel}
                  >
                    Cancel
                  </Button>
                )}
                <Button type="submit" size="sm" disabled={!canSave}>
                  Save and preview
                </Button>
              </div>
            </DocumentToolbar>
            {busy && (
              <p
                role="status"
                className="shrink-0 px-4 pb-4 text-sm text-muted-foreground sm:px-6"
              >
                Saving report…
              </p>
            )}
            {error !== undefined && (
              <div className="shrink-0 px-4 pb-4 sm:px-6">
                <ErrorNotice error={error} />
              </div>
            )}
          </>
        )}
      />
      {(catalog.isError ||
        (!!worker && catalog.isPending) ||
        items.length > 0) && (
        <details open className="shrink-0 border-t px-4 text-sm sm:px-6">
          <summary className="cursor-pointer py-2 font-medium">
            Visualizations
          </summary>
          <div className="max-h-[22dvh] space-y-2 overflow-auto pb-2">
            {catalog.isError && (
              <DataError
                error={catalog.error}
                retry={() => void catalog.refetch()}
              />
            )}
            {worker && catalog.isPending && (
              <p role="status" className="text-muted-foreground">
                Loading visualizations…
              </p>
            )}
            {!!items.length && (
              <>
                <p className="text-xs text-muted-foreground">
                  Paste the copied snippet on a blank line in your report.
                </p>
                <ReportSnippets
                  label="Visualizations"
                  items={items.map((item) => {
                    const Icon = icons[item.type];
                    return {
                      id: reportReference(item),
                      title: item.title,
                      snippet: reportSnippet(item),
                      content: (
                        <>
                          <Icon
                            aria-hidden="true"
                            className="size-4 shrink-0 text-muted-foreground"
                          />
                          <Link
                            className="min-w-0 flex-1 break-words underline-offset-2 hover:underline focus-visible:underline"
                            to="/projects/$projectId/$section"
                            params={{ projectId: project, section: "work" }}
                            search={{
                              work,
                              view: "workspace",
                              artifact: item.artifact_id,
                            }}
                          >
                            {item.title}
                          </Link>
                        </>
                      ),
                    };
                  })}
                />
              </>
            )}
          </div>
        </details>
      )}
    </form>
  );
}
