import type {
  Column,
  DataPage,
  ArtifactSpec,
  VisualizationReference,
} from "@rendering/analysis";
import { request, uploadFile } from "@/shared/http";

export * from "@rendering/analysis";

export type PublicBucket = {
  bucket: string;
  region: string;
  url: string;
  path_style: boolean;
};
export type S3Settings = PublicBucket & { anonymous: boolean };
export type DataSource = {
  id: string;
  name: string;
  personal?: boolean;
  kind: "postgresql" | "elasticsearch" | "s3" | "snowflake";
};
export type Dataset = {
  dataset_id: string;
  name: string;
  format: "csv" | "parquet" | "s3";
  s3?: PublicBucket;
  size_bytes: number;
  sha256: string;
};
export type RasterWindow = {
  x: number;
  y: number;
  width: number;
  height: number;
};
export type ArtifactRequest = PreviewRequest & {
  include_total?: boolean;
  frame?: number;
  window?: RasterWindow;
  bins?: number;
  log_bins?: boolean;
};
type Direction = "asc" | "desc";
type FilterOp = "contains" | "eq" | "is_null" | "is_not_null";
export type PreviewRequest = {
  limit?: number;
  cursor?: string;
  sort?: { field: string; direction: Direction }[];
  filters?: { field: string; op: FilterOp; value?: string }[];
};

export type VisualizationSummary = {
  artifact_id: string;
  title: string;
  type: ArtifactSpec["type"];
};

export type VisualizationRevision = VisualizationReference & {
  title: string;
  report_paths?: string[];
};
export type VisualizationDetails = VisualizationReference & {
  title?: string;
  description?: string;
};
export function visualizationDetailsAPI(project: string) {
  const path = `/projects/${encodeURIComponent(project)}/analysis/visualization-details`;
  return {
    list: (signal?: AbortSignal) =>
      request<{ titles: VisualizationDetails[] }>(path, undefined, signal),
    update: (input: VisualizationDetails) =>
      request<VisualizationDetails>(path, input),
  };
}

export function datasetAPI(project: string) {
  function path(tail: string, name?: string) {
    const query = new URLSearchParams({ project_id: project });
    if (name) query.set("name", name);
    return `/projects/${encodeURIComponent(project)}/analysis${tail}?${query}`;
  }
  return {
    list: (signal?: AbortSignal) =>
      request<{ items: Dataset[] }>(path("/datasets"), undefined, signal),
    deleteDataset: (id: string) =>
      request<{ deleted: boolean }>(
        path(`/datasets/${encodeURIComponent(id)}/delete`),
        {},
      ),
    sources: (signal?: AbortSignal) =>
      request<{ items: DataSource[]; links?: Record<string, string> }>(
        path("/sources"),
        undefined,
        signal,
      ),
    s3Settings: (id: string, signal?: AbortSignal) =>
      request<S3Settings>(
        path("/sources") + "&edit=" + encodeURIComponent(id),
        undefined,
        signal,
      ),
    saveSource: (input: {
      id?: string;
      name: string;
      kind: DataSource["kind"];
      connection: Record<string, unknown>;
      keep_credentials?: boolean;
    }) => request<DataSource>(path("/sources"), input),
    deleteSource: (id: string) =>
      request<{ deleted: boolean }>(path("/sources/delete"), { id }),
    s3ReadURL: "/ui-api" + path("/s3-read"),
    addBucket: (source: string, bucket: PublicBucket, signal: AbortSignal) =>
      request<Dataset>(path("/import"), { source, bucket }, signal, 600_000),
    importSource: (source: string, signal: AbortSignal, target?: unknown) =>
      request<Dataset>(path("/import"), { source, target }, signal, 600_000),
    upload: (file: File, signal: AbortSignal) =>
      uploadFile<Dataset>(path("/datasets/upload", file.name), file, signal),
    schema: (id: string, signal?: AbortSignal) =>
      request<Dataset & { columns: Column[] }>(
        path(`/datasets/${encodeURIComponent(id)}/schema`),
        undefined,
        signal,
      ),
    preview: (id: string, query: PreviewRequest, signal?: AbortSignal) =>
      request<DataPage>(
        path(`/datasets/${encodeURIComponent(id)}/preview`),
        query,
        signal,
      ),
  };
}

export function analysisAPI(project: string, worker: string) {
  function path(tail: string) {
    const query = new URLSearchParams({ project_id: project });
    return `/workspaces/${encodeURIComponent(worker)}/analysis${tail}?${query}`;
  }
  return {
    artifacts: (signal?: AbortSignal) =>
      request<{ items: VisualizationSummary[] }>(
        path("/artifacts"),
        undefined,
        signal,
      ),
    deleteArtifact: (id: string) =>
      request<{ deleted: boolean }>(
        path(`/artifacts/${encodeURIComponent(id)}/delete`),
        {},
      ),
    spec: (id: string, signal?: AbortSignal) =>
      request<ArtifactSpec>(
        path(`/artifacts/${encodeURIComponent(id)}`),
        undefined,
        signal,
      ),
    data: (id: string, query: ArtifactRequest, signal?: AbortSignal) =>
      request<DataPage>(
        path(`/artifacts/${encodeURIComponent(id)}/data`),
        query,
        signal,
      ),
  };
}
