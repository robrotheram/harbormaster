import { useEffect, useMemo, useRef, useState } from "react";
import { chartOptions } from "@rendering/chart-options";
import { Checkbox } from "@/components/ui/checkbox";
import { LinkedControls } from "./observation-controls";
import { createChart } from "@rendering/chart-engine";
import {
  finite,
  type ChartSpec,
  type DataPage,
  type LinkedSelection,
} from "./api";

export function AnalysisChart({
  spec,
  page,
  title,
  link,
}: {
  link?: LinkedSelection;
  spec: ChartSpec;
  page: DataPage;
  title: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState(false);
  const [dark, setDark] = useState(() =>
    document.documentElement.classList.contains("dark"),
  );
  const [logX, setLogX] = useState(false);
  const [logY, setLogY] = useState(false);
  const [brush, setBrush] = useState(false);
  const filtered = useMemo(() => {
    if (spec.chart_type === "pie" || "bins" in spec || (!logX && !logY))
      return page;
    const xi = page.columns.findIndex((c) => c.name === spec.encoding.x.field);
    const yi = page.columns.findIndex((c) => c.name === spec.encoding.y.field);
    return {
      ...page,
      rows: page.rows.filter(
        (row) =>
          (!logX || (finite(row[xi]) ?? 0) > 0) &&
          (!logY || (finite(row[yi]) ?? 0) > 0),
      ),
    };
  }, [spec, page, logX, logY]);
  const options = useMemo(
    () => chartOptions(spec, filtered, dark, { logX, logY, link }),
    [spec, filtered, dark, logX, logY, link],
  );
  useEffect(() => {
    const root = document.documentElement;
    const update = () => setDark(root.classList.contains("dark"));
    const observer = new MutationObserver(update);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    update();
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!host.current || !options) return;
    const node = host.current;
    let chart: ReturnType<typeof createChart> | undefined;
    let resize: ResizeObserver | undefined;
    try {
      chart = createChart(node);
      chart.setOption(options);
      if (link && spec.chart_type === "scatter") {
        chart.on("click", (e) => {
          if (e.name) link.select(new Set([String(e.name)]));
        });
        if (brush) {
          chart.dispatchAction({
            type: "takeGlobalCursor",
            key: "brush",
            brushOption: { brushType: "rect", brushMode: "single" },
          });
          chart.on("brushEnd", (event) => {
            const range = (event as { areas?: { coordRange?: number[][] }[] })
              .areas?.[0]?.coordRange;
            if (!range) return;
            const [[x0, x1], [y0, y1]] = range;
            const xi = filtered.columns.findIndex(
              (c) => c.name === spec.encoding.x.field,
            );
            const yi = filtered.columns.findIndex(
              (c) => c.name === spec.encoding.y.field,
            );
            const id = filtered.columns.findIndex((c) => c.name === link.field);
            const ids = new Set<string>();
            for (const row of filtered.rows) {
              const x = finite(row[xi]),
                y = finite(row[yi]);
              if (
                row[id] != null &&
                x !== null &&
                y !== null &&
                x >= x0 &&
                x <= x1 &&
                y >= y0 &&
                y <= y1
              )
                ids.add(String(row[id]));
            }
            link.select(ids);
          });
        }
      }
      resize = new ResizeObserver(() => chart?.resize());
      resize.observe(node);
    } catch {
      setError(true);
    }
    return () => {
      resize?.disconnect();
      chart?.dispose();
    };
  }, [options, brush, link, spec, filtered]);
  if (!page.rows.length)
    return (
      <p className="text-sm text-muted-foreground">
        No chart rows are available.
      </p>
    );
  if (!options)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {page.sampled || page.truncated || page.has_more
          ? "Pie charts need complete totals. Aggregate the data by category."
          : "Pie charts need nonnegative values and a positive total."}
      </p>
    );
  if (error)
    return <p role="status">The chart renderer could not draw this data.</p>;
  return (
    <>
      {spec.chart_type !== "pie" && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          {link && <LinkedControls page={page} link={link} />}
          {!("bins" in spec) && spec.encoding.x.type === "quantitative" && (
            <label className="flex items-center gap-2">
              <Checkbox
                checked={logX}
                onCheckedChange={(v) => setLogX(v === true)}
              />
              Log X
            </label>
          )}
          <label className="flex items-center gap-2">
            <Checkbox
              checked={logY}
              onCheckedChange={(v) => setLogY(v === true)}
            />
            Log Y
          </label>
          {link && (
            <label className="flex items-center gap-2">
              <Checkbox
                checked={brush}
                onCheckedChange={(v) => setBrush(v === true)}
              />
              Select area
            </label>
          )}
          {(logX || logY) && (
            <span className="text-muted-foreground" role="status">
              {"bins" in spec
                ? page.rows.filter((r) => !r[2]).length + " empty bins hidden"
                : page.rows.length - filtered.rows.length + " rows excluded"}
            </span>
          )}
        </div>
      )}
      <div
        ref={host}
        data-analysis-plot
        role="img"
        aria-label={title}
        className="h-80 min-w-0"
      />
    </>
  );
}
