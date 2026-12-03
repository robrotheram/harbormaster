import { OpenFilesProvider } from "./file-tabs";
import { ExplorerSources } from "./explorer-frame";
import { UploadFilesDialog, encodeFile, type SavedEntry } from "./upload-files";
import { useMemo, useRef, useState, type DragEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Upload } from "lucide-react";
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
import { RepositoryExplorer } from "./repository-explorer";
import type { ProjectRepository } from "@/shared/types";
import { useCheckouts } from "./checkout-browser";
import { workspaceOptions } from "@/features/workspaces/api";
import { ErrorNotice, useRequestKey } from "@/shared/components";
import { request } from "@/shared/http";
import { privateContentOptions } from "@/shared/private-content";
import { ProjectUploads, uploadKey } from "./project-uploads";
import {
  ProjectRepositorySettings,
  RepositoryTree,
  repositoryOptions,
} from "./git-browser";

type Entry = SavedEntry;
type Page = { items: Entry[]; next: string };
type VersionTarget = { trigger: HTMLButtonElement; entry: Entry };

export function ProjectFiles({
  project,
  repositories: definitions,
  projectName,
}: {
  project: string;
  repositories?: ProjectRepository[];
  projectName: string;
}) {
  const [navOpen, setNavOpen] = useState(
    () => window.matchMedia("(min-width: 48rem)").matches,
  );
  const [sections, setSections] = useState({
    worktrees: false,
    commits: false,
  });
  const [choice, setChoice] = useState("");
  const workers = useQuery(workspaceOptions(project));
  const sharedOnly =
    !!workers.data?.length && workers.data.every((w) => w.shared);
  const local = useCheckouts(project, !sharedOnly);
  const repositories = useQuery(repositoryOptions(project));
  const remotes = repositories.data?.items ?? [];
  const remote = remotes.find((item) => choice === `remote/${item.id}`);
  const [tree, selectTree] = useState("main");
  const checkoutChoices = local.checkouts.length
    ? local.checkouts
    : [{ id: "main", label: "Main checkout" }];
  const checkout =
    checkoutChoices.find((item) => item.id === tree) ?? checkoutChoices[0];
  const sources = definitions?.length ? definitions : [{ name: "" }];
  const source =
    sources.find((item) => choice === `local/${item.name}`) ?? sources[0];
  const location = remote
    ? `remote/${remote.id}`
    : `local/${sharedOnly ? "" : source.name}`;
  const nested = !sharedOnly && sources.length > 1;
  const prefix = nested ? source.name + "/" : "";
  const uploaded = useQuery({
    ...privateContentOptions,
    queryKey: ["project", project, "files", "tree"],
    queryFn: async ({ signal }) => {
      const entries: Entry[] = [];
      let after = "";
      do {
        const page = await request<Page>(
          `/projects/${encodeURIComponent(project)}/files?${new URLSearchParams({ view: "tree", after })}`,
          undefined,
          signal,
        );
        entries.push(...page.items);
        after = page.next;
      } while (after);
      return entries;
    },
  });
  const [revealed, setRevealed] = useState<Entry>();
  const items = useMemo(() => {
    return (uploaded.data ?? []).flatMap((entry) => {
      if (!nested) return [{ entry, path: entry.path }];
      const owner = definitions?.find((repo) =>
        entry.path.startsWith(repo.name + "/"),
      );
      if ((owner?.name ?? definitions?.[0]?.name) !== source.name) return [];
      return [
        { entry, path: owner ? entry.path.slice(prefix.length) : entry.path },
      ];
    });
  }, [uploaded.data, nested, definitions, source.name, prefix]);
  const picker = useRef<HTMLInputElement>(null);
  const uploadButton = useRef<HTMLButtonElement>(null);
  const [upload, setUpload] = useState<{ files: File[]; folder: string }>();
  const [dropError, setDropError] = useState("");
  const hover = useRef<HTMLElement | null>(null);
  function highlight(target: HTMLElement | null) {
    if (hover.current === target) return;
    hover.current?.removeAttribute("data-upload-hover");
    target?.setAttribute("data-upload-hover", "");
    hover.current = target;
  }
  function handleFileDrag(event: DragEvent<HTMLElement>) {
    if (
      !event.dataTransfer.types.includes("Files") ||
      !(event.target instanceof Element) ||
      !event.currentTarget.contains(event.target)
    )
      return;
    event.preventDefault();
    const target = event.target.closest<HTMLElement>(
      "[data-upload-folder], [data-upload-blocked]",
    );
    const destination = target?.dataset.uploadFolder;
    if (event.type !== "drop") {
      event.dataTransfer.dropEffect =
        destination === undefined ? "none" : "copy";
      highlight(destination === undefined ? null : target);
      return;
    }
    highlight(null);
    if (destination === undefined) return;
    if (
      Array.from(event.dataTransfer.items).some(
        (item) => item.webkitGetAsEntry?.()?.isDirectory,
      )
    ) {
      setDropError("Choose individual files inside the folder to upload.");
      return;
    }
    const files = Array.from(event.dataTransfer.files);
    if (files.length) {
      setDropError("");
      setUpload({ files, folder: destination });
    }
  }
  const [folder, setFolder] = useState("");
  const destination = folder || (nested ? source.name : "");
  const [versionTarget, setVersionTarget] = useState<VersionTarget>();
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const cache = useQueryClient();
  function revealUploads(entries: Entry[], message: string) {
    const entry = entries[0];
    const owner = nested
      ? (sources.find((repo) => entry.path.startsWith(repo.name + "/")) ??
        sources[0])
      : source;
    setChoice(`local/${owner.name}`);
    selectTree("main");
    setFolder(entry.path.split("/").slice(0, -1).join("/"));
    setRevealed(entry);
    setVersionTarget(undefined);
    cache.setQueryData<Entry[]>(["project", project, "files", "tree"], (old) =>
      Array.from(
        new Map(
          [...(old ?? []), ...entries].map((file) => [file.path, file]),
        ).values(),
      ),
    );
    setNotice(message);
    setRevision((value) => value + 1);
    void cache.invalidateQueries({ queryKey: ["project", project, "files"] });
  }

  return (
    <section
      className="project-files-page"
      onDragEnter={handleFileDrag}
      onDragOver={handleFileDrag}
      onDrop={handleFileDrag}
      onDragLeave={(event) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          !hover.current?.contains(event.relatedTarget)
        )
          highlight(null);
      }}
    >
      <h1 className="sr-only">Project files</h1>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        aria-label="Choose files to upload"
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          if (files.length) {
            setDropError("");
            setUpload({ files, folder: destination });
          }
          event.currentTarget.value = "";
        }}
      />
      <div className="project-files-status">
        {notice && (
          <p role="status" className="text-sm">
            {notice}
          </p>
        )}
        {dropError && (
          <p role="alert" className="text-sm text-destructive">
            {dropError}
          </p>
        )}
        {!!workers.error && (
          <ErrorNotice
            error={workers.error}
            onRetry={() => void workers.refetch()}
          />
        )}
        {local.error && (
          <ErrorNotice error={local.error} onRetry={local.retry} />
        )}
        {repositories.error && (
          <ErrorNotice
            error={repositories.error}
            onRetry={() => void repositories.refetch()}
          />
        )}
      </div>
      <OpenFilesProvider>
        <ProjectRepositorySettings
          project={project}
          localNames={sharedOnly ? [] : sources.map((item) => item.name)}
          current={location.startsWith("local/") ? source.name : undefined}
        >
          <ProjectUploads.Provider
            value={{
              items,
              loading: uploaded.isPending,
              error: uploaded.error,
              retry: () => void uploaded.refetch(),
              selectFolder: setFolder,
              newVersion: (entry, trigger) =>
                setVersionTarget({ entry, trigger }),
            }}
          >
            <ExplorerSources.Provider
              value={{
                active: location,
                uploadAction: (
                  <Button
                    ref={uploadButton}
                    variant="ghost"
                    size="icon-sm"
                    className="explorer-upload"
                    aria-label="Upload files"
                    title="Upload files"
                    data-upload-folder={destination}
                    onClick={() => picker.current?.click()}
                  >
                    <Upload />
                  </Button>
                ),
                navOpen,
                setNavOpen,
                select: (id) => {
                  setChoice(id);
                  setRevealed(undefined);
                  setFolder("");
                  setNotice("");
                },
                items: [
                  ...(sharedOnly ? [{ name: "" }] : sources).map((item) => ({
                    kind: "repository" as const,
                    id: `local/${item.name}`,
                    label:
                      item.name ||
                      (sharedOnly ? "Project files" : "Project repository"),
                    uploadFolder: nested ? item.name : "",
                  })),
                  ...remotes.map((item) => ({
                    kind: "remote" as const,
                    id: `remote/${item.id}`,
                    label: `${item.repository} (${item.host})`,
                  })),
                ],
              }}
            >
              {location.startsWith("local/") ? (
                <RepositoryExplorer
                  sections={sections}
                  toggleSection={(section) =>
                    setSections((current) => ({
                      ...current,
                      [section]: !current[section],
                    }))
                  }
                  key={location + ":" + checkout.id + ":" + revision}
                  initialPath={
                    revealed && checkout.id === "main"
                      ? uploadKey(revealed)
                      : ""
                  }
                  uploadsOnly={sharedOnly}
                  project={project}
                  projectName={projectName}
                  repository={source.name}
                  nested={nested}
                  checkout={checkout}
                  checkouts={checkoutChoices}
                  onCheckout={(id) => {
                    selectTree(id);
                    setRevealed(undefined);
                    setFolder("");
                  }}
                />
              ) : remote ? (
                <RepositoryTree
                  key={location}
                  project={project}
                  repository={remote}
                  repositoryNames={sources.map((item) => item.name)}
                  checkouts={local.checkouts}
                />
              ) : null}
            </ExplorerSources.Provider>
          </ProjectUploads.Provider>
        </ProjectRepositorySettings>
      </OpenFilesProvider>
      {versionTarget && (
        <NewVersionDialog
          endpoint={`/projects/${encodeURIComponent(project)}/files`}
          entry={versionTarget.entry}
          onClose={() => setVersionTarget(undefined)}
          returnFocus={() =>
            (versionTarget.trigger.isConnected
              ? versionTarget.trigger
              : uploadButton.current
            )?.focus()
          }
          onSave={(entry) => revealUploads([entry], `Saved ${entry.path}`)}
        />
      )}
      {upload && (
        <UploadFilesDialog
          project={project}
          files={upload.files}
          folder={upload.folder}
          returnFocus={() => uploadButton.current?.focus()}
          onFinish={(entries) => {
            setUpload(undefined);
            if (entries.length)
              revealUploads(
                entries,
                entries.length === 1
                  ? `Uploaded ${entries[0].path}`
                  : `Uploaded ${entries.length} files`,
              );
          }}
        />
      )}
    </section>
  );
}

function NewVersionDialog({
  endpoint,
  entry,
  onClose,
  returnFocus,
  onSave,
}: {
  endpoint: string;
  entry: Entry;
  onClose: () => void;
  returnFocus: () => void;
  onSave: (entry: Entry) => void;
}) {
  const [localFile, setLocalFile] = useState<File>();
  const requestKey = useRequestKey();
  const save = useMutation({
    mutationFn: async (file: File) => {
      const input = {
        path: entry.path,
        base_version: entry.version,
        content: await encodeFile(file),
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
          <DialogTitle>Save a new version</DialogTitle>
          <DialogDescription>{entry.path}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (localFile) save.mutate(localFile);
          }}
        >
          <label className="grid gap-1.5 text-sm font-medium">
            File
            <Input
              type="file"
              required
              disabled={save.isPending}
              onChange={(event) => setLocalFile(event.target.files?.[0])}
            />
          </label>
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
            <Button type="submit" disabled={save.isPending || !localFile}>
              {save.isPending ? "Saving…" : "Save new version"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
