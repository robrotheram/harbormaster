import type { ReactNode } from "react";
import { datasetAPI } from "./api";
import { DataTable } from "./data-table";

export function DatasetPreview({
  project,
  dataset,
  id,
  actions,
}: {
  project: string;
  dataset: string;
  id?: string;
  actions?: ReactNode;
}) {
  const api = datasetAPI(project);
  return (
    <section
      id={id}
      aria-label="Dataset schema and preview"
      className="min-w-0 space-y-3"
    >
      {actions}
      <DataTable
        key={dataset}
        project={project}
        id={dataset}
        compact
        spec={{ sortable: true, filterable: true }}
        load={(params, signal) => api.preview(dataset, params, signal)}
      />
    </section>
  );
}
