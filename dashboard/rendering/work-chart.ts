import type { EChartsCoreOption } from "echarts/core";
import { formatValue, numberValue, type ChartSpec } from "./chart-spec";

export function workChartOptions(
  spec: ChartSpec,
  theme = false,
): EChartsCoreOption {
  const { x, y: ys, type: kind, data: rows } = spec;
  const text = theme ? "#d4d4d8" : "#303038",
    grid = theme ? "#303038" : "#e4e4e7";
  const colors = [
    "#5e82f7",
    "#34b99b",
    "#c18d50",
    "#a389d4",
    "#d87586",
    "#56a8b8",
  ];
  return {
    animation: false,
    color: colors,
    textStyle: { fontFamily: "Geist Variable, sans-serif", color: text },
    aria: {
      enabled: true,
      label: { description: `${ys.join(", ")} by ${x}` },
    },
    tooltip: {
      trigger: kind === "donut" || kind === "scatter" ? "item" : "axis",
      renderMode: "richText",
      confine: true,
      valueFormatter: (v: unknown) =>
        typeof v === "number"
          ? formatValue(v, spec.unit)
          : String(v ?? "Missing"),
    },
    legend: {
      show: ys.length > 1,
      type: "scroll",
      top: 0,
      textStyle: { color: text },
    },
    ...(kind === "donut"
      ? {}
      : {
          grid: {
            left: 16,
            right: 24,
            top: ys.length > 1 ? 48 : 20,
            bottom: rows.length > 12 ? 65 : 35,
            containLabel: true,
          },
          xAxis: {
            type: kind === "scatter" ? "value" : "category",
            ...(kind === "scatter"
              ? {}
              : { data: rows.map((r) => String(r[x] ?? "Missing")) }),
            axisLabel: {
              color: text,
              hideOverlap: true,
              width: 110,
              overflow: "truncate",
            },
            axisLine: { lineStyle: { color: grid } },
          },
          yAxis: {
            type: "value",
            axisLabel: {
              color: text,
              formatter: (n: number) => formatValue(n, spec.unit),
            },
            splitLine: { lineStyle: { color: grid } },
          },
          dataZoom:
            rows.length > 12
              ? [
                  { type: "inside", xAxisIndex: 0 },
                  {
                    type: "slider",
                    xAxisIndex: 0,
                    height: 20,
                    bottom: 4,
                    textStyle: { color: text },
                  },
                ]
              : [],
        }),
    series:
      kind === "donut"
        ? [
            {
              name: ys[0],
              type: "pie",
              stillShowZeroSum: false,
              radius: ["48%", "72%"],
              label: {
                color: text,
                overflow: "truncate",
                width: 120,
                formatter: "{b}",
              },
              data: rows.flatMap((r, i) =>
                numberValue(r[ys[0]]) === null
                  ? []
                  : [
                      {
                        name: String(r[x] ?? "Missing"),
                        value: numberValue(r[ys[0]]),
                        rowIndex: i,
                      },
                    ],
              ),
            },
          ]
        : ys.map((metric) => ({
            name: metric,
            type: kind === "area" ? "line" : kind,
            connectNulls: false,
            showSymbol: rows.length <= 80,
            symbolSize: kind === "scatter" ? 9 : 6,
            ...(kind === "area" ? { areaStyle: { opacity: 0.14 } } : {}),
            data: rows.map((r, i) => ({
              name: String(r[x] ?? "Missing"),
              value:
                kind === "scatter"
                  ? [numberValue(r[x]), numberValue(r[metric])]
                  : numberValue(r[metric]),
              rowIndex: i,
            })),
          })),
  };
}
