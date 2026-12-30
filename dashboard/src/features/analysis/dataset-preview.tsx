import type { ReactNode } from "react";
import { datasetAPI, type Dataset } from "./api";
import { DataTable } from "./data-table";

export function DatasetPreview({
  project,
  dataset,
  id,
  actions,
}: {
  project: string;
  dataset: Dataset;
  id?: string;
  actions?: ReactNode;
}) {
  if (dataset.format === "s3")
    return (
      <section
        id={id}
        aria-label="Bucket details"
        className="min-w-0 space-y-2 text-sm"
      >
        {actions}
        <p className="font-medium [overflow-wrap:anywhere]">
          Public S3 bucket · {dataset.s3?.region}
          {dataset.s3?.url && " · " + dataset.s3.url}
        </p>
        <p className="text-muted-foreground">
          The workspace reads live objects on demand. Ask it to list prefixes,
          inspect a file or analyze a date range.
        </p>
      </section>
    );
  const api = datasetAPI(project);
  return (
    <section
      id={id}
      aria-label="Dataset schema and preview"
      className="min-w-0 space-y-3"
    >
      {actions}
      <DataTable
        key={dataset.dataset_id}
        project={project}
        id={dataset.dataset_id}
        compact
        spec={{ sortable: true, filterable: true }}
        load={(params, signal) =>
          api.preview(dataset.dataset_id, params, signal)
        }
      />
    </section>
  );
}
