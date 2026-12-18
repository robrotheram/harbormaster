import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { bytes } from "@/shared/format";
import { datasetAPI } from "./api";
import { DataError } from "./data-state";
import { DatasetPreview } from "./dataset-preview";
import { useProjectDatasets, projectDatasetsKey } from "./use-project-datasets";

export function ProjectDatasets({
  project,
  initialDataset,
  onExplore,
}: {
  project: string;
  initialDataset?: string;
  onExplore?: (dataset: string) => void;
}) {
  const api = datasetAPI(project);
  const client = useQueryClient();
  const key = projectDatasetsKey(project);
  const data = useProjectDatasets(project);
  const [selected, setSelected] = useState(initialDataset ?? "");
  const upload = useRef<AbortController>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [status, setStatus] = useState("");
  useEffect(() => () => upload.current?.abort(), []);
  return (
    <section aria-label="Project datasets" className="settings-panel">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={async (event) => {
          event.preventDefault();
          const file = fileInput.current?.files?.[0];
          if (!file || upload.current) return;
          const abort = new AbortController();
          upload.current = abort;
          setBusy(true);
          setStatus("Uploading and inspecting dataset…");
          setError(undefined);
          try {
            const saved = await api.upload(file, abort.signal);
            setSelected(saved.dataset_id);
            if (fileInput.current) fileInput.current.value = "";
            setStatus(`Uploaded ${saved.name}.`);
          } catch (err) {
            if (!abort.signal.aborted) setError(err);
            setStatus(abort.signal.aborted ? "Upload canceled." : "");
          } finally {
            upload.current = null;
            setBusy(false);
            void client.invalidateQueries({ queryKey: key });
          }
        }}
      >
        <label className="grid min-w-0 basis-full gap-1 text-sm sm:max-w-sm sm:basis-auto">
          CSV or Parquet file
          <Input
            ref={fileInput}
            required
            type="file"
            accept=".csv,.parquet"
            disabled={busy}
          />
        </label>
        <Button size="lg" disabled={busy}>
          Upload dataset
        </Button>
        {busy && (
          <Button
            type="button"
            variant="outline"
            size="lg"
            onClick={() => upload.current?.abort()}
          >
            Cancel upload
          </Button>
        )}
      </form>
      <p className="text-sm text-muted-foreground">
        Up to 1 GiB per file. Everyone in this project can use uploaded
        datasets.
      </p>
      {status && (
        <p role="status" className="text-sm">
          {status}
        </p>
      )}
      {!!error && <DataError projectDataset error={error} />}
      {data.isError ? (
        <DataError
          projectDataset
          error={data.error}
          retry={() => void data.refetch()}
        />
      ) : !data.data ? (
        <p role="status">Loading datasets…</p>
      ) : data.data.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Upload a file to explore its schema and rows.
        </p>
      ) : (
        <ul className="divide-y rounded-md border">
          {data.data.items.map((file) => (
            <li key={file.dataset_id}>
              <button
                type="button"
                aria-pressed={selected === file.dataset_id}
                onClick={() => setSelected(file.dataset_id)}
                className="grid w-full gap-1 p-3 text-left text-sm hover:bg-muted aria-pressed:bg-muted"
              >
                <span className="font-medium [overflow-wrap:anywhere]">
                  {file.name}
                </span>
                <span className="text-xs text-muted-foreground">
                  {file.format} · {bytes(file.size_bytes)} · {file.dataset_id}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {selected && (
        <DatasetPreview
          project={project}
          dataset={selected}
          actions={
            onExplore && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onExplore(selected)}
              >
                Explore with AI
              </Button>
            )
          }
        />
      )}
    </section>
  );
}
