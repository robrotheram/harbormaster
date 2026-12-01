import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FilePlus2, FolderOpen, GitBranch, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { CheckoutBrowser } from "./checkout-browser";
import { workspaceOptions, workspacesApi } from "@/features/workspaces/api";
import { ErrorNotice, useRequestKey } from "@/shared/components";
import { request } from "@/shared/http";
import { privateContentOptions } from "@/shared/private-content";
import {
  BrowserLayout,
  FilePreview,
  formatBytes,
  readTextPreview,
} from "./browser-layout";
import { GitBrowser } from "./git-browser";

type Entry = {
  name: string;
  path: string;
  kind: "file" | "folder";
  version?: string;
  size: number;
};

type Page = { items: Entry[]; next: string };
type SaveTarget = { trigger: HTMLButtonElement; replace?: Entry };

export function ProjectFiles({ project }: { project: string }) {
  const [choice, setTab] = useState<"checkouts" | "files" | "git">();
  const workers = useQuery(workspaceOptions(project));
  const hasCheckouts = workers.data?.some(
    (w) => w.project_worktrees && !w.shared,
  );
  const tab = choice ?? (hasCheckouts ? "checkouts" : "files");
  const [saveTarget, setSaveTarget] = useState<SaveTarget>();
  return (
    <section className="project-files-page">
      <header className="page-title">
        <h1>Project files</h1>
      </header>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b">
        <nav
          aria-label="Project file browser"
          className="settings-tabs border-b-0 max-sm:gap-x-0"
        >
          {hasCheckouts && (
            <button
              type="button"
              aria-pressed={tab === "checkouts"}
              onClick={() => setTab("checkouts")}
            >
              <GitBranch aria-hidden="true" />
              Checkouts
            </button>
          )}
          <button
            type="button"
            aria-pressed={tab === "files"}
            onClick={() => setTab("files")}
          >
            <FolderOpen aria-hidden="true" />
            Saved files
          </button>
          <button
            type="button"
            aria-pressed={tab === "git"}
            onClick={() => setTab("git")}
          >
            <GitBranch aria-hidden="true" />
            Git repositories
          </button>
        </nav>
        {tab === "files" && (
          <Button
            type="button"
            onClick={(event) => setSaveTarget({ trigger: event.currentTarget })}
          >
            <Upload aria-hidden="true" className="max-sm:hidden" />
            <span>
              Save<span className="max-[24rem]:sr-only"> to project</span>
            </span>
          </Button>
        )}
      </div>
      <div className="file-browser-stack pt-4">
        {tab === "checkouts" ? (
          <CheckoutBrowser key={project} project={project} />
        ) : tab === "files" ? (
          <SavedProjectFiles
            project={project}
            saveTarget={saveTarget}
            setSaveTarget={setSaveTarget}
          />
        ) : (
          <GitBrowser project={project} />
        )}
      </div>
    </section>
  );
}

function SavedProjectFiles({
  project,
  saveTarget,
  setSaveTarget,
}: {
  project: string;
  saveTarget?: SaveTarget;
  setSaveTarget: (target?: SaveTarget) => void;
}) {
  const [folder, setFolder] = useState("");
  const [after, setAfter] = useState("");
  const [previous, setPrevious] = useState<string[]>([]);
  const [selected, setSelected] = useState<Entry>();
  const [saved, setSaved] = useState("");
  const cache = useQueryClient();
  const base = `/projects/${encodeURIComponent(project)}`;
  const key = ["project", project, "files"] as const;
  const browse = useQuery({
    ...privateContentOptions,
    queryKey: [...key, folder, after],
    queryFn: ({ signal }) =>
      request<Page>(
        `${base}/files?${new URLSearchParams({ folder, after })}`,
        undefined,
        signal,
      ),
  });
  const url = selected?.version
    ? `/ui-api${base}/file-versions/${encodeURIComponent(selected.version)}/content`
    : undefined;
  const preview = useQuery({
    ...privateContentOptions,
    queryKey: [...key, "preview", selected?.version],
    enabled: !!url,
    queryFn: ({ signal }) => readTextPreview(url!, signal),
  });

  function openFolder(path: string) {
    setFolder(path);
    setAfter("");
    setPrevious([]);
    setSelected(undefined);
  }

  return (
    <div className="file-browser-stack gap-3">
      <p
        role="status"
        className="min-w-0 wrap-anywhere text-sm text-muted-foreground empty:sr-only"
      >
        {saved && `Saved ${saved}`}
      </p>
      <BrowserLayout
        root="Saved files"
        folder={folder}
        items={browse.data?.items}
        selected={selected?.name}
        onFolder={openFolder}
        onFile={setSelected}
        onBack={() => setSelected(undefined)}
        loading={browse.isPending}
        error={browse.error}
        retry={() => void browse.refetch()}
        previous={
          previous.length
            ? () => {
                setAfter(previous.at(-1) ?? "");
                setPrevious(previous.slice(0, -1));
                setSelected(undefined);
              }
            : undefined
        }
        next={
          browse.data?.next
            ? () => {
                setPrevious([...previous, after]);
                setAfter(browse.data.next);
                setSelected(undefined);
              }
            : undefined
        }
        preview={
          <FilePreview
            path={selected?.path}
            metadata={selected ? formatBytes(selected.size) : undefined}
            url={url}
            text={preview.data}
            loading={preview.isFetching}
            error={preview.error}
            action={
              selected?.version && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={(event) => {
                    setSaveTarget({
                      trigger: event.currentTarget,
                      replace: selected,
                    });
                  }}
                >
                  <FilePlus2 aria-hidden="true" />
                  New version
                </Button>
              )
            }
          />
        }
      />
      {saveTarget && (
        <SaveFileDialog
          project={project}
          endpoint={`${base}/files`}
          folder={folder}
          replace={saveTarget.replace}
          onClose={() => setSaveTarget(undefined)}
          returnFocus={() => saveTarget.trigger.focus()}
          onSave={(entry) => {
            setSaveTarget(undefined);
            setSaved(entry.path);
            const targetFolder = entry.path.split("/").slice(0, -1).join("/");
            if (targetFolder !== folder) openFolder(targetFolder);
            setSelected(entry);
            void cache.invalidateQueries({ queryKey: key });
          }}
        />
      )}
    </div>
  );
}

function SaveFileDialog({
  project,
  endpoint,
  folder,
  replace,
  onClose,
  returnFocus,
  onSave,
}: {
  project: string;
  endpoint: string;
  folder: string;
  replace?: Entry;
  onClose: () => void;
  returnFocus: () => void;
  onSave: (entry: Entry) => void;
}) {
  const [mode, setMode] = useState<"upload" | "worker">("upload");
  const [localFile, setLocalFile] = useState<File>();
  const [worker, setWorker] = useState("");
  const [source, setSource] = useState("");
  const [destination, setDestination] = useState(
    replace?.path ?? (folder ? `${folder}/` : ""),
  );
  const requestKey = useRequestKey();
  const workers = useQuery({
    ...privateContentOptions,
    queryKey: ["project", project, "file-import-workers"],
    queryFn: ({ signal }) => workspacesApi.list(project, signal),
    enabled: mode === "worker",
  });
  const eligibleWorkers =
    workers.data?.filter((item) => item.ready && !item.shared) ?? [];
  const save = useMutation({
    mutationFn: async () => {
      const input = {
        path: destination,
        base_version: replace?.version,
        ...(mode === "upload"
          ? { content: await encodeFile(localFile!) }
          : { worker_id: worker, source_path: source }),
      };
      return request<Entry>(endpoint, {
        ...input,
        idempotency_key: requestKey(input),
      });
    },
    onSuccess: onSave,
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) onClose();
      }}
    >
      <DialogContent
        closeButtonDisabled={save.isPending}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
        className="max-h-[90dvh] overflow-auto"
      >
        <DialogHeader>
          <DialogTitle>
            {replace ? "Save a new version" : "Save to project"}
          </DialogTitle>
          <DialogDescription>
            {replace
              ? replace.path
              : "Choose a file from this device or a ready worker. Maximum size is 1 MiB."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate();
          }}
        >
          <fieldset disabled={save.isPending} className="space-y-4">
            <label className="grid gap-1.5 text-sm font-medium">
              Source
              <select
                value={mode}
                className="h-9 rounded-md border bg-background px-2"
                onChange={(event) => {
                  setMode(
                    event.target.value === "worker" ? "worker" : "upload",
                  );
                  setLocalFile(undefined);
                }}
              >
                <option value="upload">This device</option>
                <option value="worker">Running worker</option>
              </select>
            </label>
            {mode === "upload" ? (
              <label className="grid gap-1.5 text-sm font-medium">
                File
                <Input
                  type="file"
                  required
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    setLocalFile(file);
                    if (file && !replace)
                      setDestination(
                        [folder, file.name].filter(Boolean).join("/"),
                      );
                  }}
                />
              </label>
            ) : (
              <>
                {workers.error && (
                  <ErrorNotice
                    error={workers.error}
                    onRetry={() => void workers.refetch()}
                  />
                )}
                <label className="grid gap-1.5 text-sm font-medium">
                  Worker
                  <select
                    value={worker}
                    required
                    className="h-9 rounded-md border bg-background px-2"
                    onChange={(event) => setWorker(event.target.value)}
                  >
                    <option value="">
                      {workers.isFetching
                        ? "Loading workers…"
                        : "Select a worker"}
                    </option>
                    {eligibleWorkers.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name || item.id}
                      </option>
                    ))}
                  </select>
                </label>
                {workers.isSuccess && !eligibleWorkers.length && (
                  <p className="text-sm text-muted-foreground">
                    There are no ready workers. You can upload from this device.
                  </p>
                )}
                <label className="grid gap-1.5 text-sm font-medium">
                  Worker file path
                  <Input
                    value={source}
                    required
                    placeholder="reports/result.txt"
                    onChange={(event) => setSource(event.target.value)}
                  />
                </label>
              </>
            )}
            {!replace && (
              <label className="grid gap-1.5 text-sm font-medium">
                Project file path
                <Input
                  value={destination}
                  maxLength={512}
                  required
                  placeholder="reports/result.txt"
                  onChange={(event) => setDestination(event.target.value)}
                />
              </label>
            )}
          </fieldset>
          {save.error && <ErrorNotice error={save.error} />}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={save.isPending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={
                save.isPending ||
                (mode === "upload"
                  ? !localFile
                  : !eligibleWorkers.some((item) => item.id === worker) ||
                    !source)
              }
            >
              {save.isPending
                ? "Saving…"
                : replace
                  ? "Save new version"
                  : "Save file"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

async function encodeFile(file: File) {
  if (file.size > 1_048_576)
    throw new Error("Choose a file of 1 MiB or smaller.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
  }
  return btoa(chunks.join(""));
}
