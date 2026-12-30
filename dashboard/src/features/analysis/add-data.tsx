import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownToLine,
  ArrowLeft,
  Plus,
  ChevronRight,
  Database,
  FileUp,
  LoaderCircle,
  LockKeyhole,
  Pencil,
  Search,
  Snowflake,
  Trash2,
  Users,
  Box,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { TooltipButton } from "@/shared/tooltip-button";
import { Modal } from "@/shared/components";
import { privateContentOptions } from "@/shared/private-content";
import { cn } from "@/lib/utils";
import { datasetAPI, type DataSource, type Dataset } from "./api";
import {
  ConnectionForm,
  ImportTarget,
  readTarget,
  sourceLabels,
  type ConnectionAction,
} from "./data-connection";
import { DatasetUpload } from "./dataset-upload";
import { QueryInPlace } from "./s3-query";
import { DataError } from "./data-state";

type Kind = DataSource["kind"] | "file";
const providers = {
  file: {
    icon: FileUp,
    color: "text-indigo-600 dark:text-indigo-400",
    detail: "CSV or Parquet",
  },
  postgresql: {
    icon: Database,
    color: "text-blue-600 dark:text-blue-400",
    detail: "Relational database",
  },
  elasticsearch: {
    icon: Search,
    color: "text-teal-700 dark:text-teal-400",
    detail: "Search index",
  },
  s3: {
    icon: Box,
    color: "text-amber-700 dark:text-amber-400",
    detail: "Object storage",
  },
  snowflake: {
    icon: Snowflake,
    color: "text-sky-600 dark:text-sky-300",
    detail: "Data warehouse",
  },
};
function SourceButton({
  kind,
  count,
  active,
  disabled,
  choose,
}: {
  kind: Kind;
  count: number;
  active: boolean;
  disabled: boolean;
  choose: () => void;
}) {
  const { icon: Icon, color, detail } = providers[kind];
  const service = kind === "file" ? "File upload" : sourceLabels[kind];

  return (
    <Button
      variant="ghost"
      disabled={disabled}
      aria-pressed={active}
      onClick={choose}
      className={cn(
        "h-auto min-h-10 min-w-0 justify-start gap-2 rounded-md p-2 text-left whitespace-normal aria-pressed:bg-blue-500/10 aria-pressed:text-blue-800 dark:aria-pressed:text-blue-200 @2xl:gap-3 @2xl:p-3",
        kind === "file" && "col-span-full",
      )}
    >
      <Icon
        aria-hidden="true"
        strokeWidth={1.8}
        className={cn("size-[18px] @2xl:size-5", color)}
      />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {service}
        <span className="mt-0.5 hidden text-xs font-normal text-muted-foreground @2xl:block">
          {detail}
        </span>
      </span>
      {count > 0 && (
        <span
          className="text-xs tabular-nums text-muted-foreground"
          aria-label={count + " saved"}
        >
          {count}
        </span>
      )}
      {active && (
        <ChevronRight aria-hidden="true" className="hidden @2xl:block" />
      )}
    </Button>
  );
}

type Selection = { kind: Kind; id?: string; creating?: boolean };

function connectionLabels(items: DataSource[]) {
  const counts = new Map<string, number>();
  const normalized = (name: string) => name.trim().toLowerCase();
  for (const item of items) {
    const name = normalized(item.name);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return items
    .map((item) => ({
      ...item,
      label:
        counts.get(normalized(item.name)) === 1
          ? item.name
          : `${item.name} · ${item.id.slice(-8)}`,
    }))
    .sort((a, b) =>
      a.label.localeCompare(b.label, undefined, { numeric: true }),
    );
}

function ConnectionList({
  kind,
  items,
  search,
  setSearch,
  select,
  remove,
}: {
  kind: DataSource["kind"];
  items: ReturnType<typeof connectionLabels>;
  search: string;
  setSearch: (search: string) => void;
  remove: (item: ReturnType<typeof connectionLabels>[number]) => void;
  select: (selection: Selection) => void;
}) {
  const query = search.trim().toLowerCase();
  const matches = items.filter((item) =>
    item.label.toLowerCase().includes(query),
  );
  return (
    <section className="grid min-w-0 gap-4" aria-label="Saved connections">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-semibold tracking-tight">
          {sourceLabels[kind]} connections
        </h3>
        <Button onClick={() => select({ kind, creating: true })}>
          <Plus aria-hidden="true" />
          Add connection
        </Button>
      </div>
      <div className="relative min-w-0">
        <Search
          aria-hidden="true"
          className="absolute top-2 left-2.5 size-4 text-muted-foreground"
        />
        <Input
          type="search"
          className="h-8 pl-8"
          aria-label="Search connections"
          placeholder="Search connections"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      {matches.length ? (
        <ul className="max-h-[min(42dvh,24rem)] min-w-0 divide-y overflow-y-auto border-y">
          {matches.map((source) => (
            <li key={source.id} className="flex items-center">
              <Button
                variant="ghost"
                className="h-auto min-h-12 min-w-0 flex-1 justify-start gap-3 py-2 text-left focus-visible:ring-inset"
                onClick={() => select({ kind, id: source.id })}
              >
                {source.personal ? (
                  <LockKeyhole
                    className="text-muted-foreground"
                    aria-hidden="true"
                  />
                ) : (
                  <Users className="text-muted-foreground" aria-hidden="true" />
                )}
                <span className="min-w-0 flex-1 whitespace-normal [overflow-wrap:anywhere]">
                  {source.label}
                </span>
                <span className="text-xs font-normal text-muted-foreground">
                  {source.personal ? "Private" : "Project"}
                </span>
                <ChevronRight
                  className="text-muted-foreground"
                  aria-hidden="true"
                />
              </Button>
              {source.personal && (
                <TooltipButton
                  variant="ghost"
                  size="icon"
                  aria-label={`Delete connection ${source.label}`}
                  onClick={() => remove(source)}
                >
                  <Trash2 aria-hidden="true" />
                </TooltipButton>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <p role="status">No matching connections.</p>
          <Button variant="outline" size="sm" onClick={() => setSearch("")}>
            Clear search
          </Button>
        </div>
      )}
    </section>
  );
}

export function AddData({
  project,
  done,
  onBusy,
}: {
  project: string;
  done: (saved: Dataset) => void;
  onBusy: (busy: boolean) => void;
}) {
  const api = datasetAPI(project);
  const client = useQueryClient();
  const key = ["project", project, "analysis-sources"];
  const sources = useQuery({
    ...privateContentOptions,
    queryKey: key,
    queryFn: ({ signal }) => api.sources(signal),
    retry: false,
  });
  const items = sources.data?.items ?? [];
  const [{ kind, id, creating }, setSelection] = useState<Selection>({
    kind: "file",
  });
  const [search, setSearch] = useState("");
  const connections = useMemo(
    () =>
      connectionLabels(
        (sources.data?.items ?? []).filter((source) => source.kind === kind),
      ),
    [sources.data, kind],
  );
  const item = connections.find((source) => source.id === id);

  const [action, setAction] =
    useState<Exclude<ConnectionAction, { mode: "add" }>>();
  const [error, setError] = useState<unknown>();
  const [message, setMessage] = useState("");
  const request = useRef<AbortController>(null);
  const [busy, setBusy] = useState(false);
  const [access, setAccess] = useState<
    "Use bucket" | "Copy file" | "Query in place"
  >();
  const settings = useQuery({
    ...privateContentOptions,
    queryKey: ["project", project, "s3-settings", id],
    enabled: !!item?.personal && kind === "s3",
    queryFn: ({ signal }) => api.s3Settings(id!, signal),
    retry: false,
  });
  const bucket =
    item?.personal && kind === "s3" && settings.data?.anonymous
      ? settings.data
      : undefined;
  const mode =
    access === "Query in place"
      ? access
      : bucket && access !== "Copy file"
        ? "Use bucket"
        : "Copy file";
  const [objectKey, setObjectKey] = useState("");
  const invalidKey =
    item?.personal &&
    kind === "s3" &&
    objectKey &&
    (objectKey.includes("*") || !/\.(csv|parquet)$/i.test(objectKey));
  const [saving, setSaving] = useState(false);
  useEffect(() => () => request.current?.abort(), []);
  function select(next: Selection) {
    setError(undefined);
    setMessage("");
    if (next.kind !== kind) setSearch("");
    setSelection(next);
    setAccess(undefined);
    setObjectKey("");
  }
  function changed(saved?: DataSource) {
    setAction(undefined);
    const remaining = items.filter(
      (source) => source.id !== (saved?.id ?? action?.item.id ?? id),
    );
    if (saved) remaining.push(saved);
    if (saved?.kind === "s3")
      void client.invalidateQueries({
        queryKey: ["project", project, "s3-settings", saved.id],
      });
    client.setQueryData(key, { ...sources.data, items: remaining });
    setSearch("");
    select(
      remaining.some((source) => source.kind === kind)
        ? { kind, id: saved?.id }
        : { kind: "file" },
    );
    setMessage(saved ? "Connection saved." : "Connection deleted.");
    void client.invalidateQueries({ queryKey: key });
  }
  async function run(task: (signal: AbortSignal) => Promise<Dataset>) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    onBusy(true);
    setError(undefined);
    setMessage("");
    try {
      const saved = await task(controller.signal);
      if (!controller.signal.aborted) done(saved);
    } catch (e) {
      if (controller.signal.aborted)
        setMessage(item ? "Import canceled." : "Upload canceled.");
      else setError(e);
    } finally {
      request.current = null;
      setBusy(false);
      onBusy(false);
    }
  }
  const cancel = () => request.current?.abort();
  return (
    <div className="dashboard-panel @container">
      <div className="grid min-w-0 @2xl:grid-cols-[minmax(13rem,24%)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4 border-b bg-muted/20 p-3 @2xl:border-r @2xl:border-b-0 @2xl:p-4">
          <section aria-label="Data sources">
            <h3 className="mb-2 px-2 text-sm font-semibold">Add data</h3>
            <div className="grid grid-cols-2 gap-1 @2xl:grid-cols-1">
              {(Object.keys(providers) as Kind[]).map((k) => (
                <SourceButton
                  key={k}
                  kind={k}
                  active={kind === k}
                  count={items.filter((source) => source.kind === k).length}
                  disabled={busy || saving}
                  choose={() => select({ kind: k })}
                />
              ))}
            </div>
          </section>
          {sources.isLoading && (
            <p className="px-2 text-sm text-muted-foreground" role="status">
              Loading connections…
            </p>
          )}
          {sources.isError && (
            <DataError
              error={sources.error}
              retry={() => void sources.refetch()}
            />
          )}
        </div>
        <div className="flex min-w-0 flex-col justify-center p-4 @2xl:p-7">
          <div
            className="mx-auto grid w-full min-w-0 max-w-2xl gap-4"
            key={item ? "saved-" + item.id : kind}
          >
            {message && (
              <p role="status" className="text-sm text-muted-foreground">
                {message}
              </p>
            )}
            {kind !== "file" &&
              connections.length > 0 &&
              (item || creating) && (
                <Button
                  className="w-fit -ml-2"
                  variant="ghost"
                  size="sm"
                  disabled={busy || saving}
                  onClick={() => select({ kind })}
                >
                  <ArrowLeft aria-hidden="true" />
                  {sourceLabels[kind]} connections
                </Button>
              )}
            {item ? (
              <>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <h3 className="font-semibold [overflow-wrap:anywhere]">
                      {item.label}
                    </h3>
                    <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                      {item.personal ? (
                        <LockKeyhole aria-hidden="true" className="size-3.5" />
                      ) : (
                        <Users aria-hidden="true" className="size-3.5" />
                      )}
                      {sourceLabels[item.kind]} ·{" "}
                      {item.personal
                        ? "Private connection"
                        : "Project connection"}
                    </p>
                  </div>
                  {item.personal && (
                    <>
                      <TooltipButton
                        variant="ghost"
                        size="icon"
                        disabled={busy}
                        aria-label={`${item.kind === "s3" ? "Edit S3 connection" : "Replace connection"} ${item.label}`}
                        onClick={() => setAction({ mode: "replace", item })}
                      >
                        <Pencil aria-hidden="true" />
                      </TooltipButton>
                      <TooltipButton
                        variant="ghost"
                        size="icon"
                        disabled={busy}
                        aria-label={`Delete connection ${item.label}`}
                        onClick={() => setAction({ mode: "delete", item })}
                      >
                        <Trash2 aria-hidden="true" />
                      </TooltipButton>
                    </>
                  )}
                </div>
                {item.kind === "s3" && (
                  <>
                    <div
                      role="group"
                      aria-label="S3 access"
                      className="flex w-fit max-w-full flex-wrap gap-1 rounded-lg bg-muted p-1"
                    >
                      {(["Use bucket", "Copy file", "Query in place"] as const)
                        .filter((option) => option !== "Use bucket" || bucket)
                        .map((option) => (
                          <Button
                            key={option}
                            type="button"
                            size="sm"
                            variant={mode === option ? "outline" : "ghost"}
                            aria-pressed={mode === option}
                            disabled={busy}
                            onClick={() => {
                              setAccess(option);
                              setError(undefined);
                              setMessage("");
                            }}
                          >
                            {option}
                          </Button>
                        ))}
                    </div>
                    {item.personal && settings.isLoading && (
                      <p
                        role="status"
                        className="text-sm text-muted-foreground"
                      >
                        Loading bucket settings…
                      </p>
                    )}
                    {item.personal && settings.isError && (
                      <DataError
                        error={settings.error}
                        retry={() => void settings.refetch()}
                      />
                    )}
                    {item.personal &&
                      mode !== "Use bucket" &&
                      !settings.isLoading && (
                        <label className="grid min-w-0 gap-2 text-sm font-medium">
                          Object key
                          <Input
                            required
                            disabled={busy}
                            value={objectKey}
                            onChange={(event) =>
                              setObjectKey(event.target.value)
                            }
                            placeholder="exports/orders.parquet"
                            aria-invalid={!!invalidKey}
                          />
                          {invalidKey && (
                            <span
                              role="alert"
                              className="text-xs text-destructive"
                            >
                              Enter one CSV or Parquet key without wildcards.{" "}
                              {bucket &&
                                "Switch to “Use bucket” for other formats or multiple objects."}
                            </span>
                          )}
                        </label>
                      )}
                  </>
                )}
                {mode === "Use bucket" && bucket ? (
                  <div className="grid min-w-0 gap-4">
                    <div className="space-y-1 text-sm">
                      <code className="block [overflow-wrap:anywhere]">
                        s3://{bucket.bucket}
                      </code>
                      <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                        {bucket.region}
                        {bucket.url && " · " + bucket.url}
                      </p>
                    </div>
                    <p className="text-sm text-muted-foreground">
                      Everyone in this project can see the bucket address. The
                      workspace needs network access to list and read files on
                      demand, including NetCDF and other non-tabular data.
                    </p>
                    <div className="flex flex-wrap justify-end gap-2">
                      {busy && (
                        <Button variant="outline" onClick={cancel}>
                          Cancel
                        </Button>
                      )}
                      <Button
                        size="lg"
                        disabled={busy}
                        onClick={() =>
                          void run((signal) =>
                            api.addBucket(
                              item.id,
                              {
                                bucket: bucket.bucket,
                                region: bucket.region,
                                url: bucket.url,
                                path_style: bucket.path_style,
                              },
                              signal,
                            ),
                          )
                        }
                      >
                        <Box aria-hidden="true" />
                        {busy ? "Adding…" : "Add bucket"}
                      </Button>
                    </div>
                  </div>
                ) : mode === "Query in place" && item.kind === "s3" ? (
                  <QueryInPlace
                    url={api.s3ReadURL}
                    source={item.id}
                    objectKey={
                      item.personal ? (invalidKey ? "" : objectKey) : undefined
                    }
                    busy={busy}
                    onBusy={(value) => {
                      setBusy(value);
                      onBusy(value);
                      setError(undefined);
                    }}
                    save={(file) =>
                      void run((signal) => api.upload(file, signal))
                    }
                    cancelSave={cancel}
                  />
                ) : (
                  <form
                    className="grid min-w-0 gap-4"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const form = e.currentTarget;
                      void run((signal) =>
                        api.importSource(
                          item.id,
                          signal,
                          item.personal
                            ? item.kind === "s3"
                              ? { key: objectKey }
                              : readTarget(form, item.kind)
                            : undefined,
                        ),
                      );
                    }}
                  >
                    {item.personal && item.kind !== "s3" && (
                      <fieldset disabled={busy} className="min-w-0">
                        <ImportTarget kind={item.kind} />
                      </fieldset>
                    )}
                    <p className="text-sm text-muted-foreground">
                      {item.kind === "s3"
                        ? "CSV or Parquet · Up to 1 GiB per file. For larger files, choose Query in place."
                        : "Up to 10,000 rows and 16 MiB per snapshot."}
                    </p>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      {busy && (
                        <Button
                          type="button"
                          variant="outline"
                          onClick={cancel}
                        >
                          Cancel import
                        </Button>
                      )}
                      <Button
                        disabled={
                          busy ||
                          (item.personal &&
                            item.kind === "s3" &&
                            (!objectKey || !!invalidKey))
                        }
                        size="lg"
                      >
                        {busy ? (
                          <LoaderCircle
                            aria-hidden="true"
                            className="animate-spin"
                          />
                        ) : (
                          <ArrowDownToLine aria-hidden="true" />
                        )}
                        {busy ? "Importing…" : "Import snapshot"}
                      </Button>
                    </div>
                  </form>
                )}
              </>
            ) : kind === "file" ? (
              <DatasetUpload
                busy={busy}
                cancel={cancel}
                clearError={() => {
                  setError(undefined);
                  setMessage("");
                }}
                submit={(file) =>
                  void run((signal) => api.upload(file, signal))
                }
              />
            ) : !creating && connections.length > 0 ? (
              <ConnectionList
                kind={kind}
                items={connections}
                select={select}
                remove={(item) => setAction({ mode: "delete", item })}
                search={search}
                setSearch={setSearch}
              />
            ) : sources.isLoading ? null : (
              <>
                <h3 className="text-lg font-semibold tracking-tight">
                  Connect to {sourceLabels[kind]}
                </h3>
                <ConnectionForm
                  project={project}
                  action={{ mode: "add", kind }}
                  close={() => select({ kind: "file" })}
                  done={changed}
                  onBusy={(value) => {
                    setSaving(value);
                    onBusy(value);
                  }}
                />
              </>
            )}
            {!!error && <DataError projectDataset error={error} />}
            {mode === "Copy file" && (item || kind === "file") && (
              <p className="flex items-start gap-2 text-xs leading-5 text-muted-foreground">
                <Users aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                Everyone in this project can read the dataset.
              </p>
            )}
          </div>
        </div>
      </div>
      {action && (
        <Modal
          title={
            action.mode === "delete"
              ? "Delete connection"
              : action.item.kind === "s3"
                ? "Edit S3 connection"
                : "Replace connection"
          }
          onClose={() => setAction(undefined)}
          closeDisabled={saving}
        >
          <ConnectionForm
            project={project}
            action={action}
            close={() => setAction(undefined)}
            done={changed}
            onBusy={setSaving}
          />
        </Modal>
      )}
    </div>
  );
}
