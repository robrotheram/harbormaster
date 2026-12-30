import { cn } from "@/lib/utils";
import {
  lazy,
  Suspense,
  useCallback,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { FullscreenButton } from "@/components/ui/fullscreen-button";
import { useQuery } from "@tanstack/react-query";
import { privateContentOptions } from "@/shared/private-content";
import {
  analysisAPI,
  type ArtifactSpec,
  type LinkedSelection,
  type RasterWindow,
} from "./api";
import { DataTable } from "./data-table";
import { DataError, DataNotice } from "./data-state";
import { EditVisualizationDetails } from "./edit-visualization-details";
import { useVisualizationDetails } from "./use-visualization-details";
import { useVisualizationSpec } from "./use-visualization-spec";

import {
  BinControls,
  FrameControls,
  LinkedControls,
} from "./observation-controls";

type SharedSelection = { scope: string; ids: Set<string> };
type Plot = Exclude<ArtifactSpec, { type: "table" }>;
const GeoPoints = lazy(() => import("./geo-points"));
const AnalysisChart = lazy(() =>
  import("./analysis-chart").then(({ AnalysisChart }) => ({
    default: AnalysisChart,
  })),
);

export function Visualization({
  project,
  worker,
  id,
  linked,
  setLinked,
  canEditDetails = false,
  fallbackTitle,
  actions,
  className,
}: {
  project: string;
  worker: string;
  id: string;
  linked?: SharedSelection;
  setLinked?: (s: SharedSelection) => void;
  canEditDetails?: boolean;
  fallbackTitle?: string;
  actions?: ReactNode;
  className?: string;
}) {
  const pane = useRef<HTMLElement>(null);
  const api = analysisAPI(project, worker);
  const query = useVisualizationSpec(project, worker, id);
  const personal = useVisualizationDetails(project);
  const custom = personal.data?.titles?.find(
    (item) => item.worker_id === worker && item.artifact_id === id,
  );
  const spec = query.data;
  const title = custom?.title ?? fallbackTitle ?? spec?.title;
  const description = custom?.description ?? spec?.description ?? "";
  let content: ReactNode;
  if (!worker) {
    content = <p role="status">The originating worker is unavailable.</p>;
  } else if (query.isError) {
    content = (
      <DataError error={query.error} retry={() => void query.refetch()} />
    );
  } else if (query.isPending) {
    content = (
      <p role="status" className="text-sm">
        Loading visualization…
      </p>
    );
  } else if (!spec) {
    content = (
      <p role="status">
        The worker returned an invalid visualization specification.
      </p>
    );
  } else if (spec.type === "table") {
    content = (
      <DataTable
        key={`${worker}/${id}`}
        project={project}
        worker={worker}
        id={id}
        spec={spec.visualization}
        load={(params, signal) => api.data(id, params, signal)}
      />
    );
  } else if (spec.link && setLinked) {
    content = (
      <LinkedPair
        spec={spec}
        title={title ?? spec.title}
        worker={worker}
        project={project}
        linked={linked}
        setLinked={setLinked}
      />
    );
  } else {
    content = (
      <VisualData
        key={worker + "/" + id}
        spec={spec}
        title={title ?? spec.title}
        worker={worker}
        project={project}
      />
    );
  }
  if (!title) return content;
  return (
    <section
      ref={pane}
      aria-label={title}
      data-fullscreen-pane
      className={cn(
        "analysis-visualization my-3 min-w-0 space-y-3 rounded-md border bg-card p-3 sm:p-4",
        className,
      )}
    >
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <div className="flex items-start gap-1">
            <h3 className="min-w-0 self-center font-semibold">{title}</h3>
            {canEditDetails && spec && (
              <EditVisualizationDetails
                project={project}
                worker={worker}
                id={id}
                title={title}
                description={description}
                disabled={personal.isPending}
              />
            )}
          </div>
          {description && (
            <p className="whitespace-pre-wrap text-sm text-muted-foreground">
              {description}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-start gap-2">
          {spec && <FullscreenButton target={pane} />}
          {actions}
        </div>
      </header>
      {content}
    </section>
  );
}

type PlotProps = { spec: Plot; title: string; worker: string; project: string };

function LinkedPair({
  spec,
  title,
  worker,
  project,
  linked,
  setLinked,
}: PlotProps & {
  linked?: SharedSelection;
  setLinked: (s: SharedSelection) => void;
}) {
  const link = spec.link!;
  const peer = useVisualizationSpec(project, worker, link.peer);
  const other = peer.data;
  const scope = JSON.stringify([project, worker, link.group]);
  const ids = linked?.scope === scope ? linked.ids : new Set<string>();
  const select = useCallback(
    (ids: Set<string>) => setLinked({ scope, ids }),
    [scope, setLinked],
  );
  const match =
    other &&
    other.type !== "table" &&
    other.type !== spec.type &&
    other.link?.group === link.group &&
    other.link.peer === spec.artifact_id;
  return (
    <div className="@container min-w-0">
      <div className="grid min-w-0 gap-4 @4xl:grid-cols-2">
        <section
          className="min-w-0 space-y-2"
          aria-label={title + " selection"}
        >
          <VisualData
            spec={spec}
            title={title}
            worker={worker}
            project={project}
            link={{ field: link.id, ids, select }}
          />
        </section>
        {match ? (
          <section className="min-w-0 space-y-2" aria-label={other.title}>
            <h4 className="font-medium">{other.title}</h4>
            <VisualData
              key={other.artifact_id}
              spec={other}
              title={other.title}
              worker={worker}
              project={project}
              link={{ field: other.link!.id, ids, select }}
            />
          </section>
        ) : (
          !peer.isPending && (
            <p role="status">
              The linked visualization is unavailable or has a different link
              group.
            </p>
          )
        )}
      </div>
    </div>
  );
}

function VisualData({
  spec,
  title,
  worker,
  project,
  link,
}: PlotProps & { link?: LinkedSelection }) {
  const [frame, setFrame] = useState(0);
  const [hist, setHist] = useState(() =>
    spec.type === "chart" && "bins" in spec.visualization
      ? { bins: spec.visualization.bins, log_bins: false }
      : undefined,
  );
  const params = hist ?? (spec.timeline ? { frame } : {});
  const query = useQuery({
    ...privateContentOptions,
    queryKey: [
      "project",
      project,
      "analysis-visual-data",
      worker,
      spec.artifact_id,
      params,
    ],
    queryFn: async ({ signal }) => ({
      page: await analysisAPI(project, worker).data(
        spec.artifact_id,
        params,
        signal,
      ),
      frame,
    }),
    placeholderData: (previous) => previous,
    retry: false,
  });
  const shown = query.data?.frame;
  const loadWindow = useCallback(
    (window: RasterWindow, signal: AbortSignal) =>
      analysisAPI(project, worker).data(
        spec.artifact_id,
        { window, frame: spec.timeline ? shown : undefined },
        signal,
      ),
    [worker, project, spec.artifact_id, spec.timeline, shown],
  );
  const data = query.data?.page;
  return (
    <>
      {spec.timeline && (
        <FrameControls
          timeline={spec.timeline}
          frame={frame}
          shown={shown}
          busy={query.isFetching}
          failed={query.isError}
          change={setFrame}
        />
      )}
      {hist && (
        <BinControls
          count={hist.bins}
          log={hist.log_bins}
          apply={(bins, log_bins) => setHist({ bins, log_bins })}
        />
      )}
      {query.isError ? (
        <DataError error={query.error} retry={() => void query.refetch()} />
      ) : !data ? (
        <p role="status" className="text-sm">
          Loading visualization data…
        </p>
      ) : (
        <>
          <DataNotice data={data} />
          {hist && (
            <p className="text-sm text-muted-foreground" role="status">
              {query.isFetching
                ? "Updating bins…"
                : `${data.rows.reduce((n, row) => n + Number(row[2]), 0)} observations · ${data.excluded ?? 0} excluded`}
            </p>
          )}
          {link && <LinkedControls page={data} link={link} />}
          <Suspense
            fallback={
              <p role="status" className="text-sm">
                Loading renderer…
              </p>
            }
          >
            {spec.type === "chart" ? (
              <AnalysisChart
                spec={spec.visualization}
                page={data}
                title={title}
                link={link}
              />
            ) : (
              <GeoPoints
                spec={spec.visualization}
                page={data}
                link={link}
                loadWindow={loadWindow}
                hierarchy={spec.hierarchy}
                project={project}
                worker={worker}
              />
            )}
          </Suspense>
        </>
      )}
    </>
  );
}
