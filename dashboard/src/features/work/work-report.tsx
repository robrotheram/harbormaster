import { useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { BookPlus, FileText, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { QueryErrorNotice } from "@/shared/components";
import { ReportBuilder } from "@/features/analysis/report-builder";
import { useReportParts } from "@/features/analysis/use-report-parts";
import {
  defaultReportDraft,
  reportDraft,
  reportFilename,
  reportFindings,
  projectReportMarkdown,
} from "@/features/analysis/report-model";
import { ReportPreview } from "@/features/analysis/report-preview";
import { workApi, type Attempt, type WorkItem } from "./api";
import {
  reportPathPrefix,
  useCompletedReports,
  type CompletedReport,
} from "./completed-report";
import { usePersonalWork } from "./personal-work";

function reportKey({ worker, path }: CompletedReport) {
  return `${worker}/${path}`;
}

export function WorkReport({
  project,
  work,
  attempts,
  pinnedAttempt,
  loadingAttempts,
  reply,
  replyAttempt,
  canEdit,
}: {
  project: string;
  work: WorkItem;
  attempts: Attempt[];
  pinnedAttempt?: string;
  loadingAttempts: boolean;
  reply: string;
  replyAttempt?: string;
  canEdit: boolean;
}) {
  const client = useQueryClient();
  const personal = usePersonalWork();
  const [selected, setSelected] = useState<string>();
  const [version, setVersion] = useState<number>();
  const [editing, setEditing] = useState<CompletedReport | "new">();
  const newPath = useRef<string>(undefined);
  const { library, queryKey } = useCompletedReports({
    project,
    work,
    attempts,
    pinnedAttempt,
    reply,
    replyAttempt,
    enabled: !loadingAttempts,
  });
  const reports = library.data ?? [];
  const current =
    reports.find((report) => reportKey(report) === selected) ?? reports[0];
  const currentKey = current && reportKey(current);
  const captures = current?.captures ?? [];
  const earlier =
    captures.at(-1) === current?.markdown ? captures.slice(0, -1) : captures;
  const historical = version === undefined ? undefined : earlier[version];
  useEffect(() => {
    if (currentKey) setSelected((previous) => previous ?? currentKey);
  }, [currentKey]);
  const source = editing === "new" ? undefined : editing;
  const editable = canEdit && !pinnedAttempt;
  const showEditor = editable && (!!editing || (!current && library.isFetched));
  const worker = source?.worker ?? work.workspace_id;
  const draftKey = `${work.id}:${source ? reportKey(source) : `${worker}/new`}`;
  const draft =
    personal.reportDrafts[draftKey] ??
    (source
      ? reportDraft(source.markdown, source.path)
      : {
          ...defaultReportDraft,
          findings: reports.length ? "" : reportFindings(reply),
        });

  async function save(title: string, markdown: string) {
    if (!source && !newPath.current) {
      const suffix = Array.from(
        crypto.getRandomValues(new Uint8Array(6)),
        (value) => value.toString(16).padStart(2, "0"),
      ).join("");
      newPath.current = `${reportPathPrefix(work.id)}${reportFilename(title)}-${suffix}.md`;
    }
    const path = source?.path ?? newPath.current!;
    if (markdown !== source?.markdown)
      await workApi.saveReport(project, work.id, worker, {
        path,
        markdown,
        previous: source?.markdown,
      });
    const saved = { path, worker, markdown, captures: source?.captures };
    await client.cancelQueries({ queryKey, exact: true });
    client.setQueryData<CompletedReport[]>(queryKey, (old = []) => {
      const index = old.findIndex(
        (report) => reportKey(report) === reportKey(saved),
      );
      return index < 0
        ? [...old, saved]
        : old.map((report, i) => (i === index ? saved : report));
    });
    personal.setReportDraft(draftKey, undefined);
    newPath.current = undefined;
    setSelected(reportKey(saved));
    setVersion(undefined);
    setEditing(undefined);
  }

  return (
    <div className="grid min-h-0 min-w-0 flex-1 grid-rows-[auto_minmax(0,1fr)] lg:grid-cols-[14rem_minmax(0,1fr)] lg:grid-rows-1">
      <aside
        aria-label="Reports"
        className="flex min-h-0 min-w-0 flex-col border-b px-3 py-4 lg:border-r lg:border-b-0"
      >
        <div className="mb-3 flex shrink-0 items-center justify-between gap-2">
          <h2 className="px-1 text-sm font-semibold">Reports</h2>
          {editable && (
            <Button
              size="xs"
              variant="outline"
              onClick={() => setEditing("new")}
            >
              <Plus /> New report
            </Button>
          )}
        </div>
        {!!reports.length && (
          <ul className="grid max-h-[20dvh] min-h-0 gap-1 overflow-y-auto overscroll-contain lg:max-h-none">
            {reports.map((report) => {
              const key = reportKey(report);
              const active = editing !== "new" && currentKey === key;
              return (
                <li key={key}>
                  <Button
                    aria-current={active ? "true" : undefined}
                    className="h-auto w-full justify-start px-2 py-2 text-left whitespace-normal"
                    variant={active ? "secondary" : "ghost"}
                    size="sm"
                    title={report.path}
                    onClick={() => {
                      setSelected(key);
                      setVersion(undefined);
                      setEditing(undefined);
                    }}
                  >
                    <FileText className="shrink-0 text-muted-foreground" />
                    <span className="min-w-0 break-words">
                      {reportDraft(report.markdown, report.path).title}
                    </span>
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </aside>
      <div className="flex min-h-0 min-w-0 flex-col">
        {library.isError && (
          <div className="px-4 pt-4 sm:px-6">
            <QueryErrorNotice
              query={library}
              message="Could not load reports."
              retrying={library.isFetching}
            />
          </div>
        )}
        {showEditor ? (
          <ReportBuilder
            key={draftKey}
            project={project}
            work={work.id}
            worker={worker}
            source={source}
            draft={draft}
            onChange={(draft) => personal.setReportDraft(draftKey, draft)}
            onSave={save}
            onCancel={
              current
                ? () => {
                    personal.setReportDraft(draftKey, undefined);
                    newPath.current = undefined;
                    setEditing(undefined);
                    void library.refetch();
                  }
                : undefined
            }
          />
        ) : current ? (
          <WorkspaceReportPreview
            key={reportKey(current)}
            project={project}
            source={
              historical === undefined
                ? current
                : { ...current, markdown: historical }
            }
            versionPicker={
              earlier.length > 0 && (
                <NativeSelect
                  size="sm"
                  wrapperClassName="@md:w-fit"
                  aria-label="Report version"
                  value={historical === undefined ? "latest" : version}
                  onChange={(event) =>
                    setVersion(
                      event.target.value === "latest"
                        ? undefined
                        : Number(event.target.value),
                    )
                  }
                >
                  <option value="latest">
                    Version {earlier.length + 1} (latest)
                  </option>
                  {earlier
                    .map((_, index) => (
                      <option key={index} value={index}>
                        Version {index + 1}
                      </option>
                    ))
                    .reverse()}
                </NativeSelect>
              )
            }
            onEdit={
              editable &&
              historical === undefined &&
              !library.isPlaceholderData &&
              current.worker === work.workspace_id
                ? () => setEditing(current)
                : undefined
            }
          />
        ) : loadingAttempts || library.isPending ? (
          <p role="status" className="p-5 text-sm text-muted-foreground">
            Loading reports…
          </p>
        ) : (
          !library.isError && (
            <p className="p-5 text-sm text-muted-foreground">
              No reports are available.
            </p>
          )
        )}
      </div>
    </div>
  );
}

function WorkspaceReportPreview({
  project,
  source,
  versionPicker,
  onEdit,
}: {
  project: string;
  source: CompletedReport;
  versionPicker?: ReactNode;
  onEdit?: () => void;
}) {
  const { parts, preparing } = useReportParts(
    project,
    source.markdown,
    source.worker,
  );
  const navigate = useNavigate();
  const { wikiImport } = usePersonalWork();
  const { title } = reportDraft(source.markdown, source.path);
  function copyToWiki() {
    wikiImport.current = {
      title,
      text: projectReportMarkdown(source.markdown, source.worker),
    };
    void navigate({
      to: "/projects/$projectId/$section",
      params: { projectId: project, section: "design" },
      search: { view: "report", page: "new-report" },
    });
  }
  return (
    <ReportPreview
      project={project}
      report={{
        title,
        markdown: source.markdown,
        parts,
      }}
      source={source}
      preparing={preparing}
      toolbarStart={
        <>
          {versionPicker}
          <Button
            className="mr-auto"
            variant="outline"
            onClick={copyToWiki}
            title="Open a private draft for review before publishing"
          >
            <BookPlus /> Copy to wiki
          </Button>
        </>
      }
      onEdit={onEdit}
    />
  );
}
