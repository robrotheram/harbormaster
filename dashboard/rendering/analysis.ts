export type Column = { name: string; type: string };
export type Cell = string | number | boolean | null;

export type RasterData = { width: number; height: number; float32_le: string };

export type DataPage = {
  raster?: RasterData;
  excluded?: number;
  total?: number;
  columns: Column[];
  rows: Cell[][];
  next_cursor: string | null;
  has_more: boolean;
  truncated: boolean;
  sampled: boolean;
};

export type TimeSeries = {
  field: string;
  frames: string[];
  cadence_seconds?: number;
};
export type Hierarchy = {
  id: string;
  levels: {
    label: string;
    artifact_id: string;
    parent: string;
    id: string;
    x: string;
    y: string;
  }[];
};
export type LinkedSelection = {
  field: string;
  ids: Set<string>;
  select: (ids: Set<string>) => void;
};
type Envelope = {
  link?: { id: string; group: string; peer: string };
  timeline?: TimeSeries;
  hierarchy?: Hierarchy;
  schema_version: "1.0";
  artifact_id: string;
  title: string;
  description?: string;
  data: { source_type: "dataset" | "query_result"; reference: string };
};
export type Axis = {
  field: string;
  type: "temporal" | "quantitative" | "nominal";
  label?: string;
};
export type TableSpec = {
  page_size?: number;
  sortable?: boolean;
  filterable?: boolean;
  columns?: { field: string }[];
};
type ChartColors = Record<string, string>;
type CartesianChart = {
  chart_type: "line" | "bar" | "scatter" | "histogram";
  encoding: { x: Axis; y: Axis; series?: string; tooltip?: string[] };
  style?: {
    category_colors?: ChartColors;
    series_colors?: ChartColors;
    gridlines?: { x?: boolean; y?: boolean };
  };
};
type PieChart = {
  chart_type: "pie";
  encoding: { category: string; value: string };
  style?: { category_colors?: ChartColors };
};
type Distribution = {
  chart_type: "histogram";
  bins: number;
  encoding: { x: Axis };
};
export type ChartSpec = CartesianChart | PieChart | Distribution;
type GeoView = {
  coordinate_system: {
    type: "geographic" | "projected" | "cartesian";
    crs?: string;
  };
  view: { mode: "map" | "cartesian"; auto_fit?: boolean };
};
export type GeoPointSpec = GeoView & {
  geometry: "point";
  layer?: "points" | "heatmap" | "grid" | "hexagon" | "contour" | "screen_grid";
  radius_px?: number;
  cell_size_m?: number;
  radius_m?: number;
  cell_size_px?: number;
  thresholds?: number[];
  encoding: {
    x: string;
    y: string;
    color?: string;
    weight?: string;
    group?: string;
  };
};
export type GeoShapeSpec = GeoView & {
  geometry: "path" | "polygon" | "geojson";
  encoding: { shape: string };
};
export type GeoRasterSpec = {
  geometry: "raster";
  coordinate_system:
    | { type: "geographic"; crs: "EPSG:4326" }
    | { type: "projected"; crs: "EPSG:3857" };
  view: { mode: "map"; auto_fit?: boolean };
  encoding: { x: string; y: string; value: string };
  bounds: [number, number, number, number];
  width: number;
  height: number;
  domain: [number, number];
  colors: string[];
  unit?: string;
  nodata?: number;
};
export type GeoSpec = GeoPointSpec | GeoShapeSpec | GeoRasterSpec;
export type ArtifactSpec = Envelope &
  (
    | { type: "table"; visualization: TableSpec }
    | { type: "chart"; visualization: ChartSpec }
    | { type: "geo"; visualization: GeoSpec }
  );

export type VisualizationReference = {
  worker_id: string;
  artifact_id: string;
};

export function artifactReference(value: string): string | undefined {
  const id = value.trim();
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id) ? id : undefined;
}

export function visualizationReference(
  value: string,
  defaultWorker: string,
): VisualizationReference | undefined {
  const parts = value.trim().split("/");
  if (parts.length > 2) return;
  const [worker, artifact] =
    parts.length === 2 ? parts : [defaultWorker, parts[0]];
  const worker_id = parts.length === 2 ? artifactReference(worker) : worker;
  const artifact_id = artifactReference(artifact);
  if (worker_id !== undefined && artifact_id) return { worker_id, artifact_id };
}

export function finite(value: Cell | undefined): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim()))
    return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
