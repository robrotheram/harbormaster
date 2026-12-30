import { init, use, type EChartsCoreOption } from "echarts/core";
import { BarChart, LineChart, ScatterChart, PieChart } from "echarts/charts";
import {
  GridComponent,
  BrushComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
  AriaComponent,
} from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
use([
  BarChart,
  LineChart,
  ScatterChart,
  PieChart,
  GridComponent,
  BrushComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
  AriaComponent,
  SVGRenderer,
]);
export const createChart = (element: HTMLElement) =>
  init(element, undefined, { renderer: "svg" });

export function chartImage(options: EChartsCoreOption, width = 880) {
  const chart = init(null, undefined, {
    renderer: "svg",
    ssr: true,
    width,
    height: Math.min(360, Math.max(220, Math.round(width * 0.65))),
  });
  try {
    chart.setOption(options);
    return (
      "data:image/svg+xml," + encodeURIComponent(chart.renderToSVGString())
    );
  } finally {
    chart.dispose();
  }
}
