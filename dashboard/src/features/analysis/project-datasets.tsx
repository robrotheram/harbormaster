import { useState } from "react";
import { Modal } from "@/shared/components";
import { privateContentOptions } from "@/shared/private-content";
import { ConnectionForm } from "./data-connection";
import { datasetAPI, type DataSource, type Dataset } from "./api";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Box,
  Check,
  ChevronRight,
  Copy,
  FileSpreadsheet,
  Pencil,
  Plus,
  Search,
  Table2,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TooltipButton } from "@/shared/tooltip-button";
import { bytes } from "@/shared/format";
import { AddData } from "./add-data";
import { DataError } from "./data-state";
import { DatasetPreview } from "./dataset-preview";
import { useProjectDatasets, projectDatasetsKey } from "./use-project-datasets";

function DatasetIdentity({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
      <code className="select-all [overflow-wrap:anywhere]">{id}</code>
      <TooltipButton
        variant="ghost"
        size="icon"
        aria-label={copied ? "Dataset ID copied" : "Copy dataset ID"}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(id);
            setCopied(true);
            setFailed(false);
            setTimeout(() => setCopied(false), 2000);
          } catch {
            setFailed(true);
          }
        }}
      >
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      </TooltipButton>
      {failed && <span role="status">Select the ID to copy it manually.</span>}
    </div>
  );
}

export function ProjectDatasets({
  project,
  initialDataset,
  onExplore,
  embedded = false,
}: {
  project: string;
  initialDataset?: string;
  onExplore?: (dataset: string) => void;
  embedded?: boolean;
}) {
  const client = useQueryClient();
  const data = useProjectDatasets(project);
  const files = data.data?.items ?? [];
  const [selected, setSelected] = useState(initialDataset ?? "");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [notice, setNotice] = useState("");
  const sourceKey = ["project", project, "analysis-sources"];
  const sources = useQuery({
    ...privateContentOptions,
    queryKey: sourceKey,
    queryFn: ({ signal }) => datasetAPI(project).sources(signal),
    enabled: files.length > 0 && !adding,
    retry: false,
  });
  const [deleting, setDeleting] = useState<Dataset>();
  const [deleteError, setDeleteError] = useState<unknown>();
  function confirmDelete(file: Dataset) {
    setDeleteError(undefined);
    setDeleting(file);
  }
  async function removeDataset() {
    if (!deleting || busy) return;
    setBusy(true);
    setDeleteError(undefined);
    try {
      await datasetAPI(project).deleteDataset(deleting.dataset_id);
      const key = projectDatasetsKey(project);
      await client.cancelQueries({ queryKey: key });
      client.setQueryData<{ items: Dataset[] }>(
        key,
        (old) =>
          old && {
            items: old.items.filter(
              (file) => file.dataset_id !== deleting.dataset_id,
            ),
          },
      );
      setDeleting(undefined);
      open("");
      setSearch("");
      void client.invalidateQueries({ queryKey: key });
      void client.invalidateQueries({ queryKey: sourceKey });
    } catch (error) {
      setDeleteError(error);
    } finally {
      setBusy(false);
    }
  }
  const [editing, setEditing] = useState<DataSource>();
  const byId = new Map(
    sources.data?.items
      ?.filter((source) => source.personal && source.kind === "s3")
      .map((source) => [source.id, source]),
  );
  const linked = (id: string) => byId.get(sources.data?.links?.[id] ?? "");
  const current = linked(selected);
  const active = files.find((file) => file.dataset_id === selected);
  const matches = files.filter((file) =>
    [file.name, file.dataset_id, file.format].some((value) =>
      value.toLowerCase().includes(search.trim().toLowerCase()),
    ),
  );
  function open(id: string) {
    setAdding(false);
    setSelected(id);
    setNotice("");
  }
  function done(saved: Dataset) {
    const key = projectDatasetsKey(project);
    client.setQueryData<{ items: Dataset[] }>(key, (previous) => ({
      items: [
        saved,
        ...(previous?.items ?? []).filter(
          (file) => file.dataset_id !== saved.dataset_id,
        ),
      ],
    }));
    void client.invalidateQueries({ queryKey: key });
    setSearch("");
    open(saved.dataset_id);
    setNotice("Dataset added.");
  }
  return (
    <section
      aria-label="Project datasets"
      className="@container min-w-0 space-y-4"
    >
      <header className="page-title items-center gap-2">
        {embedded ? (
          <h2 className="text-lg font-semibold">Datasets</h2>
        ) : (
          <h1>Datasets</h1>
        )}
        {!adding && !selected && files.length > 0 && (
          <div className="relative ml-auto max-w-64 flex-1">
            <Search
              aria-hidden="true"
              className="absolute top-2 left-2.5 hidden size-4 text-muted-foreground @sm:block"
            />
            <Input
              type="search"
              aria-label="Search datasets"
              className="h-8 px-2 @sm:pl-8"
              placeholder="Search"
              title="Search by name, format or ID"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        )}
        {adding ? (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => setAdding(false)}
          >
            <ArrowLeft aria-hidden="true" />
            {selected ? "Back to preview" : "Back to datasets"}
          </Button>
        ) : (
          <Button onClick={() => setAdding(true)}>
            <Plus aria-hidden="true" />
            Add data
          </Button>
        )}
      </header>
      {deleting && (
        <Modal
          title="Delete dataset"
          closeDisabled={busy}
          onClose={() => setDeleting(undefined)}
        >
          <div className="grid gap-4 text-sm">
            <p>
              Delete{" "}
              <strong className="[overflow-wrap:anywhere]">
                {deleting.name}
              </strong>{" "}
              for everyone in this project? This cannot be undone.
            </p>
            <p className="text-muted-foreground">
              Visualizations that use this dataset may stop working. Saved
              connections and original source files will stay intact.
            </p>
            {!!deleteError && <DataError error={deleteError} projectDataset />}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => setDeleting(undefined)}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                disabled={busy}
                onClick={removeDataset}
              >
                {busy ? "Deleting…" : "Delete dataset"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {editing && (
        <Modal
          title="Edit S3 connection"
          onClose={() => setEditing(undefined)}
          closeDisabled={busy}
        >
          <ConnectionForm
            project={project}
            action={{
              mode: "replace",
              item: { ...editing, label: editing.name },
            }}
            onBusy={setBusy}
            close={() => setEditing(undefined)}
            done={() => {
              setEditing(undefined);
              void client.invalidateQueries({ queryKey: sourceKey });
              setNotice("Connection updated.");
            }}
          />
        </Modal>
      )}
      {data.isError && (
        <DataError
          projectDataset
          error={data.error}
          retry={() => void data.refetch()}
        />
      )}
      {adding ? (
        <AddData project={project} done={done} onBusy={setBusy} />
      ) : selected ? (
        <>
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2"
            onClick={() => open("")}
          >
            <ArrowLeft aria-hidden="true" />
            Back to datasets
          </Button>
          <div className="dashboard-panel min-w-0 space-y-4 p-3 @xl:p-5">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b pb-3">
              <div className="min-w-0">
                {notice && (
                  <p
                    role="status"
                    className="mb-1 flex items-center gap-1 text-xs text-muted-foreground"
                  >
                    <Check aria-hidden="true" className="size-4" />
                    {notice}
                  </p>
                )}
                <div className="flex flex-wrap items-baseline gap-x-3">
                  <h3 className="text-lg font-semibold tracking-tight [overflow-wrap:anywhere]">
                    {active?.name ?? "Dataset preview"}
                  </h3>
                  {active && active.format !== "s3" && (
                    <span className="text-xs text-muted-foreground">
                      {active.format === "csv" ? "CSV" : "Parquet"} ·{" "}
                      {bytes(active.size_bytes)}
                    </span>
                  )}
                </div>
                <DatasetIdentity id={selected} key={selected} />
              </div>
              {current && (
                <Button variant="outline" onClick={() => setEditing(current)}>
                  <Pencil aria-hidden="true" />
                  Edit S3 connection
                </Button>
              )}
              {active && (
                <TooltipButton
                  variant="ghost"
                  size="icon"
                  aria-label="Delete dataset"
                  onClick={() => confirmDelete(active)}
                >
                  <Trash2 aria-hidden="true" />
                </TooltipButton>
              )}
              {onExplore && (
                <Button variant="outline" onClick={() => onExplore(selected)}>
                  Explore with AI
                </Button>
              )}
            </div>
            {active && <DatasetPreview project={project} dataset={active} />}
          </div>
        </>
      ) : data.isPending ? (
        <p role="status">Loading datasets…</p>
      ) : !files.length ? (
        !data.isError && (
          <p role="status" className="text-sm text-muted-foreground">
            No datasets in this project yet.
          </p>
        )
      ) : matches.length ? (
        <ul aria-label="Shared datasets" className="dashboard-panel divide-y">
          {matches.map((file) => {
            const source = linked(file.dataset_id);
            const Icon =
              file.format === "s3"
                ? Box
                : file.format === "csv"
                  ? FileSpreadsheet
                  : Table2;
            return (
              <li key={file.dataset_id} className="flex items-center">
                <Button
                  className="h-auto min-w-0 flex-1 justify-start gap-3 rounded-none px-3 py-3 text-left @lg:px-4"
                  variant="ghost"
                  onClick={() => open(file.dataset_id)}
                >
                  <Icon
                    className={
                      file.format === "csv"
                        ? "size-5 text-emerald-700 dark:text-emerald-400"
                        : "size-5 text-blue-600 dark:text-blue-400"
                    }
                    aria-hidden="true"
                  />
                  <span className="grid min-w-0 flex-1 gap-1">
                    <span className="whitespace-normal [overflow-wrap:anywhere]">
                      {file.name}
                      {source && (
                        <span className="ml-2 text-xs text-muted-foreground">
                          S3
                        </span>
                      )}
                    </span>
                    <span className="truncate font-mono text-xs font-normal text-muted-foreground">
                      {file.dataset_id}
                    </span>
                  </span>
                  <span className="hidden w-20 text-sm font-normal text-muted-foreground @lg:block">
                    {file.format === "s3"
                      ? "S3 bucket"
                      : file.format === "csv"
                        ? "CSV"
                        : "Parquet"}
                  </span>
                  <span className="text-right text-xs font-normal text-muted-foreground tabular-nums">
                    {file.format === "s3" ? "Live" : bytes(file.size_bytes)}
                  </span>
                  <ChevronRight
                    className="text-muted-foreground"
                    aria-hidden="true"
                  />
                </Button>
                {source && (
                  <TooltipButton
                    className="mr-2"
                    variant="ghost"
                    size="icon"
                    aria-label={`Edit S3 connection for ${file.name}`}
                    onClick={() => setEditing(source)}
                  >
                    <Pencil aria-hidden="true" />
                  </TooltipButton>
                )}
                <TooltipButton
                  variant="ghost"
                  className="mr-2"
                  size="icon"
                  aria-label={`Delete dataset ${file.name}`}
                  onClick={() => confirmDelete(file)}
                >
                  <Trash2 aria-hidden="true" />
                </TooltipButton>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="flex flex-wrap items-center gap-3 border-t py-4 text-sm">
          <span role="status">No matching datasets.</span>
          <Button variant="outline" onClick={() => setSearch("")}>
            Clear search
          </Button>
        </div>
      )}
    </section>
  );
}
