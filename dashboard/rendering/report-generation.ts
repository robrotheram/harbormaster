import type { ArtifactSpec, DataPage, GeoSpec } from "./analysis";
import {
  reportDataNote,
  type ReportFigure,
  type ReportPart,
  type ReportSource,
} from "./report-model";

export async function prepareReportParts({
  load,
  captureMap,
  items,
  signal,
}: {
  load: (worker: string) => {
    spec: (id: string, signal: AbortSignal) => Promise<ArtifactSpec>;
    data: (
      id: string,
      query: { limit?: number },
      signal: AbortSignal,
    ) => Promise<DataPage>;
  };
  captureMap: (
    spec: GeoSpec,
    page: DataPage,
    signal: AbortSignal,
    item: ReportSource,
  ) => Promise<ReportFigure | null>;
  items: ReportSource[];
  signal: AbortSignal;
}) {
  const parts: ReportPart[] = [];
  for (const item of items) {
    signal.throwIfAborted();
    const { worker_id: worker, artifact_id: id } = item;
    const title = item.title ?? id;
    const api = load(worker);
    const part: ReportPart = {
      item: { ...item, title },
    };
    let loaded = false;
    try {
      const spec = await api.spec(id, signal);
      if (
        spec.schema_version !== "1.0" ||
        spec.artifact_id !== id ||
        !["table", "chart", "geo"].includes(spec.type) ||
        (item.type !== undefined && spec.type !== item.type)
      )
        throw new Error("Invalid artifact");
      part.item = { ...item, title: item.title ?? spec.title, type: spec.type };
      const page = await api.data(
        id,
        spec.type === "table" ? { limit: 25 } : {},
        signal,
      );
      loaded = true;
      part.note = reportDataNote(page, spec.type === "table");
      if (spec.timeline)
        part.note = [spec.timeline.frames[0], part.note]
          .filter(Boolean)
          .join(" · ");
      if (page.excluded)
        part.note = [part.note, `${page.excluded} observations excluded`]
          .filter(Boolean)
          .join(" · ");
      if (spec.type === "table") {
        part.table = page;
      } else if (spec.type === "chart") {
        const { chartOptions } = await import("./chart-options");
        const { chartImage } = await import("./chart-engine");
        const options =
          page.rows.length && chartOptions(spec.visualization, page);
        if (options)
          part.figure = {
            src: chartImage(options),
          };
      } else {
        if (spec.visualization.geometry === "raster" && page.raster) {
          const { width, height, encoding, coordinate_system } =
            spec.visualization;
          const summary =
            page.raster.width < width || page.raster.height < height
              ? "Cell averages"
              : "Source pixels";
          part.note = [
            part.note,
            encoding.value,
            `${width} × ${height}`,
            coordinate_system.crs,
            summary,
          ]
            .filter(Boolean)
            .join(" · ");
        }
        part.figure =
          (await captureMap(spec.visualization, page, signal, item)) ??
          undefined;
      }
    } catch {
      signal.throwIfAborted();
      part.unavailable = true;
      if (!loaded) part.note = "Data is unavailable on the originating worker.";
    }
    if (loaded && part.item.type !== "table" && !part.figure) {
      part.unavailable = true;
      part.note = [
        part.note,
        "A static preview could not be created for this visualization.",
      ]
        .filter(Boolean)
        .join(" ");
    }
    parts.push(part);
  }
  signal.throwIfAborted();
  return parts;
}
