import type { EChartsCoreOption } from "echarts/core";
import {
  finite,
  type Axis,
  type Cell,
  type ChartSpec,
  type DataPage,
  type LinkedSelection,
} from "./analysis";

const palettes = {
  dark: ["#7e9ef8", "#4cc5ad", "#e9ad64", "#baa0ee", "#ed8da3", "#64bfd3"],
  light: ["#476bd2", "#168975", "#a55b18", "#7e5bbd", "#b74e72", "#217d96"],
};

function chartTheme(dark: boolean) {
  return {
    palette: dark ? palettes.dark : palettes.light,
    text: dark ? "#e2e6ed" : "#293240",
    label: dark ? "#b4becd" : "#4e5b6c",
    grid: dark ? "#343d49" : "#dbe2eb",
    border: dark ? "#576475" : "#a0adbd",
    surface: dark ? "#242a33" : "#ffffff",
  };
}

function colorFor(
  colors: Record<string, string> | undefined,
  name: string,
  index: number,
  palette: string[],
) {
  return colors && Object.hasOwn(colors, name)
    ? colors[name]
    : palette[index % palette.length];
}

function axisValue(value: Cell, axis: Axis) {
  if (axis.type === "quantitative") return finite(value);
  if (axis.type === "temporal") {
    if (typeof value !== "string") return null;
    const date = /^\d{4}-\d\d-\d\dT[\d:.]+$/.test(value) ? value + "Z" : value;
    const timestamp = Date.parse(date);
    return Number.isFinite(timestamp) ? timestamp : null;
  }
  return value === null ? null : String(value);
}

function pieOptions(
  spec: Extract<ChartSpec, { chart_type: "pie" }>,
  page: DataPage,
  theme: ReturnType<typeof chartTheme>,
) {
  if (page.sampled || page.truncated || page.has_more) return;
  const category = page.columns.findIndex(
    ({ name }) => name === spec.encoding.category,
  );
  const value = page.columns.findIndex(
    ({ name }) => name === spec.encoding.value,
  );
  const totals = new Map<string, number>();
  for (const row of page.rows) {
    const amount = finite(row[value]);
    if (amount === null || amount === 0) continue;
    if (amount < 0) return;
    const name = String(row[category] ?? "Not recorded");
    totals.set(name, (totals.get(name) ?? 0) + amount);
  }
  if (
    !totals.size ||
    !Number.isFinite(
      [...totals.values()].reduce((sum, value) => sum + value, 0),
    )
  )
    return;
  return {
    tooltip: { trigger: "item", formatter: "{b}\n{c} ({d}%)" },
    legend: {
      type: "scroll",
      bottom: 0,
      left: "center",
      textStyle: { color: theme.label, width: 120, overflow: "truncate" },
    },
    series: [
      {
        type: "pie",
        radius: "67%",
        center: ["50%", "44%"],
        itemStyle: { borderColor: theme.surface, borderWidth: 1.5 },
        label: {
          color: theme.text,
          formatter: "{d}%",
        },
        labelLine: {
          lineStyle: { color: theme.border },
          length: 8,
          length2: 6,
        },
        minShowLabelAngle: 18,
        data: [...totals].map(([name, value], index) => ({
          name,
          value,
          itemStyle: {
            color: colorFor(
              spec.style?.category_colors,
              name,
              index,
              theme.palette,
            ),
          },
        })),
      },
    ],
  };
}

export function chartOptions(
  spec: ChartSpec,
  page: DataPage,
  dark = false,
  controls: { logX?: boolean; logY?: boolean; link?: LinkedSelection } = {},
): EChartsCoreOption | undefined {
  const theme = chartTheme(dark);
  const base = {
    animation: false,
    aria: { enabled: true },
    textStyle: { fontFamily: "Geist Variable, sans-serif", color: theme.text },
  };
  const tooltip = {
    renderMode: "richText",
    confine: true,
    backgroundColor: theme.surface,
    borderColor: theme.border,
    textStyle: { color: theme.text },
  };
  if (spec.chart_type === "pie") {
    const options = pieOptions(spec, page, theme);
    return (
      options && {
        ...base,
        ...options,
        tooltip: { ...tooltip, ...options.tooltip },
      }
    );
  }

  if ("bins" in spec) {
    const { x } = spec.encoding;
    const label = x.label || x.field;
    const format = (v: Cell) => String(Number(Number(v).toPrecision(6)));
    const ranges = page.rows.map(
      ([low, high], i) =>
        `[${format(low)}, ${format(high)}${i === page.rows.length - 1 ? "]" : ")"}`,
    );
    return {
      ...base,
      grid: { left: 12, right: 18, top: 30, bottom: 42, containLabel: true },
      xAxis: {
        type: "category",
        name: label,
        nameLocation: "middle",
        nameGap: 32,
        data: ranges,
        axisLabel: { color: theme.label, hideOverlap: true },
      },
      yAxis: {
        type: controls.logY ? "log" : "value",
        name: "Count",
        minInterval: 1,
        axisLabel: { color: theme.label },
        splitLine: { lineStyle: { color: theme.grid } },
      },
      tooltip: {
        ...tooltip,
        trigger: "item",
        formatter: ({ dataIndex }: { dataIndex: number }) =>
          `${label} ${ranges[dataIndex]}\nCount ${page.rows[dataIndex][2]}`,
      },
      series: [
        {
          type: "bar",
          barCategoryGap: 0,
          itemStyle: {
            color: theme.palette[0],
            borderColor: theme.surface,
            borderWidth: 0.5,
          },
          data: page.rows.map((row) =>
            controls.logY && !row[2] ? null : row[2],
          ),
        },
      ],
    };
  }
  const { x, y, series } = spec.encoding;
  const indexOf = (field: string) =>
    page.columns.findIndex(({ name }) => field === name);
  const xIndex = indexOf(x.field);
  const yIndex = indexOf(y.field);
  const seriesIndex = series ? indexOf(series) : -1;
  const histogram = spec.chart_type === "histogram";
  const category = x.type === "nominal";
  const categoryBars =
    spec.chart_type === "bar" &&
    category &&
    !series &&
    !spec.style?.series_colors;
  const groups = new Map<string, [string | number, number | null][]>();
  const labels = new Set<string>();
  const sourceRows = new Map<string, Cell[][]>();
  const idIndex = controls.link ? indexOf(controls.link.field) : -1;
  for (const row of page.rows) {
    const key =
      seriesIndex < 0 ? y.label || y.field : String(row[seriesIndex] ?? "null");
    const value = axisValue(row[xIndex], x);
    if (value === null) continue;
    const seriesRows = groups.get(key) || [];
    if (category) labels.add(String(value));
    seriesRows.push([category ? String(value) : value, finite(row[yIndex])]);
    groups.set(key, seriesRows);
    if (spec.chart_type === "scatter") {
      const rows = sourceRows.get(key) ?? [];
      rows.push(row);
      sourceRows.set(key, rows);
    }
  }
  const axisLabel = { color: theme.label, hideOverlap: true, fontSize: 12 };
  const axisLine = { lineStyle: { color: theme.border } };
  const axisName = { color: theme.text, fontSize: 12 };
  const splitLine = (show: boolean) => ({
    show,
    lineStyle: { color: theme.grid },
  });
  const categoryOrder = new Map(
    [...labels].map((label, index) => [label, index]),
  );
  return {
    ...base,
    brush: controls.link
      ? { toolbox: [], xAxisIndex: 0, yAxisIndex: 0, brushMode: "single" }
      : undefined,
    grid: {
      left: 12,
      right: 24,
      top: series ? 57 : 30,
      bottom: 42,
      containLabel: true,
    },
    xAxis: {
      type: controls.logX
        ? "log"
        : category
          ? "category"
          : x.type === "temporal"
            ? "time"
            : "value",
      data: category ? [...labels] : undefined,
      name: x.label || x.field.replaceAll("_", " "),
      scale: x.type === "quantitative",
      boundaryGap: histogram ? ["5%", "5%"] : undefined,
      nameLocation: "middle",
      nameGap: 32,
      nameTextStyle: axisName,
      axisLabel: { ...axisLabel, width: 105, overflow: "truncate" },
      axisLine,
      axisTick: { show: false },
      splitLine: splitLine(spec.style?.gridlines?.x ?? false),
    },
    yAxis: {
      type: controls.logY ? "log" : "value",
      name: y.label || y.field.replaceAll("_", " "),
      nameLocation: "end",
      nameTextStyle: { ...axisName, align: "left" },
      axisLabel,
      axisTick: { show: false },
      splitLine: splitLine(spec.style?.gridlines?.y ?? true),
    },
    tooltip: {
      ...tooltip,
      ...(spec.chart_type === "scatter" && {
        formatter: ({
          seriesName,
          dataIndex,
        }: {
          seriesName: string;
          dataIndex: number;
        }) => {
          const row = sourceRows.get(seriesName)?.[dataIndex];
          return page.columns
            .map(
              ({ name }, i) =>
                `${i === xIndex ? x.label || name : i === yIndex ? y.label || name : name}  ${row?.[i] ?? "—"}`,
            )
            .join("\n");
        },
      }),
      trigger: spec.chart_type === "scatter" ? "item" : "axis",
      axisPointer: {
        type: spec.chart_type === "bar" && category ? "shadow" : "line",
      },
    },
    legend: series
      ? { type: "scroll", top: 0, textStyle: { color: theme.label } }
      : undefined,
    series: [...groups].map(([name, data], index) => {
      const color = colorFor(
        spec.style?.series_colors,
        name,
        index,
        theme.palette,
      );
      return {
        type: histogram ? "bar" : spec.chart_type,
        name,
        data: controls.link
          ? data.map((value, i) => {
              const id = sourceRows.get(name)?.[i][idIndex];
              const selected = id != null && controls.link!.ids.has(String(id));
              return {
                value,
                name: id == null ? "" : String(id),
                symbolSize: selected ? 12 : 7,
                itemStyle: {
                  opacity: controls.link!.ids.size && !selected ? 0.3 : 1,
                  borderColor: theme.text,
                  borderWidth: selected ? 2 : 0,
                },
              };
            })
          : categoryBars
            ? data.map(([label, value]) => ({
                value: [label, value],
                itemStyle: {
                  color: colorFor(
                    spec.style?.category_colors,
                    String(label),
                    categoryOrder.get(String(label)) ?? 0,
                    theme.palette,
                  ),
                },
              }))
            : data,
        itemStyle: {
          color,
          borderRadius: spec.chart_type === "bar" ? 3 : undefined,
        },
        barCategoryGap: histogram ? 0 : undefined,
        barMaxWidth: spec.chart_type === "bar" ? 60 : undefined,
        lineStyle: { color, width: 2.75 },
        symbol: "circle",
        symbolSize: 6,
        showSymbol: spec.chart_type === "line" && data.length <= 14,
        emphasis: { focus: series ? "series" : "self" },
      };
    }),
  };
}
