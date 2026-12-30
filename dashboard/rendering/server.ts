// Browser-free entry point for dashboard reads. Only authorized project
// content reaches these functions. No worker, editor or HTTP client is bundled.
import { chartImage } from "./chart-engine";
import { parseChartSpec } from "./chart-spec";
import { diagramImage } from "./diagram-render";
import { workChartOptions } from "./work-chart";

export function figure(kind: string, source: string) {
  if (kind === "mermaid") return diagramImage(source);
  if (kind === "workbench-chart")
    return chartImage(workChartOptions(parseChartSpec(source)));
  throw new Error("Unknown figure");
}
