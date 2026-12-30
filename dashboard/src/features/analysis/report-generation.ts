import { analysisAPI } from "./api";
import { prepareReportParts as prepare } from "@rendering/report-generation";
import type { ReportSource } from "@rendering/report-model";

export function prepareReportParts({
  project,
  items,
  signal,
}: {
  project: string;
  items: ReportSource[];
  signal: AbortSignal;
}) {
  return prepare({
    items,
    signal,
    load: (worker) => analysisAPI(project, worker),
    captureMap: async (spec, page, signal) => {
      const { captureReportMap } = await import("./report-map");
      return captureReportMap(spec, page, signal);
    },
  });
}
