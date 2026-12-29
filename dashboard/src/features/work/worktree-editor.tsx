import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { useBlocker } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Check,
  FilePlus2,
  History,
  RefreshCw,
  Trash2,
  Undo2,
} from "lucide-react";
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
import { ErrorNotice, QueryErrorNotice } from "@/shared/components";
import { decodeBase64File } from "@/shared/file-content";
import { APIError } from "@/shared/http";
import { privateContentOptions } from "@/shared/private-content";
import { TooltipButton } from "@/shared/tooltip-button";
import { FileViewer } from "../file-viewer/viewer";
import { FileDirectory } from "../project-files/path-tree";
import {
  changeWorktreeFile,
  editLimit,
  filePathError,
  fileText,
  type WorktreeChange,
} from "../project-files/worktree-files";
import { workApi, type WorkItem } from "./api";
import { SourceEditor } from "./source-editor";
import "./worktree-editor.css";

// Typing in a large file must not rerender every expanded folder on each keystroke.
const EditorDirectory = memo(FileDirectory);

type Draft = {
  path: string;
  attempt: string;
  original?: ReturnType<typeof decodeBase64File>;
  text: string;
};

type Props = {
  project: string;
  item: WorkItem;
  canWrite: boolean;
  running: boolean;
  onHistory: () => void;
  onEditing: (editing: boolean) => void;
};

function NewFile({
  paths,
  onCreate,
  onClose,
}: {
  paths: string[];
  onCreate: (path: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const path = name.trim();
  const error =
    path &&
    (filePathError(path) ||
      (paths.some(
        (entry) =>
          entry === path ||
          entry.startsWith(path + "/") ||
          path.startsWith(entry + "/"),
      ) &&
        "A file or folder already uses this path."));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New file</DialogTitle>
          <DialogDescription>
            Include folders in the path to create them when you save.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (path && !error) onCreate(path);
          }}
        >
          <label className="grid gap-2 text-sm font-medium">
            File path
            <Input
              autoFocus
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              placeholder="src/helpers.ts"
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={!!error}
              aria-describedby={error ? "new-file-error" : undefined}
            />
          </label>
          {error && (
            <p
              id="new-file-error"
              role="alert"
              className="text-sm text-destructive"
            >
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!path || !!error}>
              Open in editor
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function WorktreeEditor({
  project,
  item,
  canWrite,
  running,
  onHistory,
  onEditing,
}: Props) {
  const client = useQueryClient();
  const [selected, setSelected] = useState("");
  const [showFile, setShowFile] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  const [creating, setCreating] = useState(false);
  const [deletion, setDeletion] =
    useState<Extract<WorktreeChange, { action: "delete" }>>();
  const [next, setNext] = useState<() => void>();
  const attempt = item.latest_attempt_id ?? "";
  const checkout = [item.id, item.workspace_id, "editor", attempt, running];
  const tree = useQuery({
    ...privateContentOptions,
    queryKey: ["project", project, "workspace-files", ...checkout],
    queryFn: ({ signal }) => workApi.files(project, item.id, signal),
    enabled: !!item.workspace_id,
    staleTime: Infinity,
  });
  const paths = tree.data?.paths ?? [];
  const path =
    draft?.path ??
    (selected ||
      paths.find((p) => !p.includes("/") && !p.startsWith(".")) ||
      paths[0] ||
      "");
  const isNew = !!draft && !draft.original;
  const entries = useMemo(
    () => (isNew && !paths.includes(path) ? [...paths, path] : paths),
    [isNew, paths, path],
  );
  const file = useQuery({
    ...privateContentOptions,
    queryKey: ["project", project, "workspace-file", ...checkout, path],
    queryFn: async ({ signal }) => {
      const result = await workApi.file(project, item.id, path, signal);
      if (result.path !== path)
        throw new APIError("WORKSPACE_FILES_UNAVAILABLE", 503);
      return decodeBase64File(result.content ?? "");
    },
    enabled: !!path && !isNew && !deletion,
    staleTime: Infinity,
    retry: false,
  });
  const save = useMutation({
    ...privateContentOptions,
    mutationFn: (change: WorktreeChange) =>
      changeWorktreeFile(client, project, item.id, change),
    onSuccess: (_, change) => {
      setDraft(undefined);
      setDeletion(undefined);
      setSelected(change.action === "delete" ? "" : change.path);
      setShowFile(change.action !== "delete");
    },
    onError: () => setDeletion(undefined),
  });
  const busy = save.isPending;
  const blocker = useBlocker({
    shouldBlockFn: () => !!draft || busy,
    enableBeforeUnload: !!draft || busy,
    withResolver: true,
  });
  const dirty = !!draft;
  useEffect(() => {
    onEditing(dirty || busy);
    return () => onEditing(false);
  }, [busy, dirty, onEditing]);
  const leave = useCallback(
    (action: () => void) => {
      if (busy) return;
      if (dirty) setNext(() => action);
      else action();
    },
    [busy, dirty],
  );
  const reset = save.reset;
  const openFile = useCallback(
    (p: string) => {
      if (p === path) setShowFile(true);
      else
        leave(() => {
          reset();
          setSelected(p);
          setShowFile(true);
        });
    },
    [path, leave, reset],
  );
  function cancel() {
    setNext(undefined);
    blocker.reset?.();
  }
  function discard() {
    if (busy) return;
    setNext(undefined);
    setDraft(undefined);
    save.reset();
    next?.();
    blocker.proceed?.();
  }
  function refresh() {
    save.reset();
    void tree.refetch();
    if (path && !isNew) void file.refetch();
    if (isNew) setShowFile(false);
  }
  const source = draft ? draft.original : file.data;
  const editable =
    isNew ||
    (!!source && source.text !== null && source.blob.size <= editLimit);
  const outdated = draft && draft.attempt !== attempt;
  const writable = canWrite && !outdated && !filePathError(path);
  const original = useMemo(
    () => source?.text?.replace(/\r\n?/g, "\n") ?? "",
    [source],
  );
  const stale =
    save.error instanceof APIError &&
    save.error.code === "WORKTREE_REVIEW_CHANGED";
  function write() {
    if (!draft || !writable || busy || stale) return;
    const { attempt, path, text, original } = draft;
    save.mutate(
      original
        ? {
            action: "edit",
            path,
            attempt,
            original: original.blob,
            text: fileText(text, original.text ?? ""),
          }
        : { action: "create", path, attempt, text },
    );
  }
  return (
    <section
      aria-label="Task editor"
      className="task-editor"
      data-open={showFile && !!path}
    >
      <aside className="task-editor-sidebar">
        <div className="task-editor-bar">
          <h3 className="mr-auto pl-1 text-[13px] font-medium">Task files</h3>
          <TooltipButton
            variant="ghost"
            size="icon-sm"
            aria-label="Refresh files"
            disabled={busy || tree.isFetching}
            onClick={() => leave(refresh)}
          >
            <RefreshCw />
          </TooltipButton>
          {canWrite && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => leave(() => setCreating(true))}
            >
              <FilePlus2 /> New file
            </Button>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-1">
          <EditorDirectory
            paths={entries}
            selected={path}
            onFile={openFile}
            loading={tree.isLoading}
            error={tree.error}
            retry={tree.refetch}
          />
          {save.isSuccess && save.variables.action === "delete" && (
            <p
              role="status"
              className="break-all px-3 py-2 text-xs text-muted-foreground"
            >
              Deleted {save.variables.path}
            </p>
          )}
          {tree.data?.truncated && (
            <p className="px-3 py-1 text-xs text-muted-foreground">
              Only part of this checkout is listed.
            </p>
          )}
        </div>
        <div className="flex border-t p-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => leave(onHistory)}
          >
            <History /> Run files
          </Button>
        </div>
      </aside>
      <div className="task-editor-main">
        <div className="task-editor-bar">
          <TooltipButton
            className="task-editor-back"
            variant="ghost"
            size="icon-sm"
            aria-label="Back to file list"
            onClick={() => setShowFile(false)}
          >
            <ArrowLeft />
          </TooltipButton>
          <bdi className="task-editor-name" title={path}>
            {path}
          </bdi>
          <span
            role="status"
            className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground"
          >
            {busy ? (
              deletion ? (
                "Deleting…"
              ) : (
                "Saving…"
              )
            ) : !canWrite || outdated ? (
              running ? (
                "Read only · Agent running"
              ) : (
                "Read only"
              )
            ) : draft ? (
              <>
                <span className="size-1.5 rounded-full bg-primary" />
                {isNew ? "New" : "Unsaved"}
              </>
            ) : save.isSuccess && save.variables.action !== "delete" ? (
              <>
                <Check className="size-3.5" />
                Saved to task
              </>
            ) : source && !writable ? (
              "Read only"
            ) : source && !editable && source.text !== null ? (
              "Over 1 MiB"
            ) : null}
          </span>
          {draft && (
            <TooltipButton
              variant="ghost"
              size="icon-sm"
              aria-label="Discard changes"
              disabled={busy}
              onClick={() => leave(refresh)}
            >
              <Undo2 />
            </TooltipButton>
          )}
          {writable && !isNew && source && !draft && (
            <TooltipButton
              variant="ghost"
              size="icon-sm"
              aria-label="Delete file"
              disabled={busy}
              onClick={() =>
                setDeletion({
                  action: "delete",
                  attempt,
                  path,
                  original: source.blob,
                })
              }
            >
              <Trash2 />
            </TooltipButton>
          )}
          {writable && editable && (
            <Button
              size="sm"
              onClick={write}
              disabled={!draft || busy || stale}
              aria-keyshortcuts="Control+S Meta+S"
            >
              Save
            </Button>
          )}
        </div>
        {draft && item.approval && !outdated && (
          <p role="status" className="border-b bg-muted/30 px-3 py-2 text-xs">
            Saving clears the current approval. Review the updated task before
            merging.
          </p>
        )}
        {(save.isError || outdated) && (
          <ErrorNotice
            error={save.error}
            message={
              outdated
                ? "A newer run has started. Copy your changes before reloading."
                : stale
                  ? "The file or task changed. Copy your edits before reloading the latest version."
                  : undefined
            }
            onRetry={stale || outdated ? () => leave(refresh) : undefined}
          />
        )}
        {!path ? (
          <p className="m-auto p-4 text-center text-sm text-muted-foreground">
            {tree.isLoading
              ? "Loading files…"
              : paths.length || !canWrite
                ? "Select a file to view it."
                : "Create a file to start editing."}
          </p>
        ) : editable ? (
          <SourceEditor
            path={path}
            value={draft?.text ?? original}
            readOnly={!writable || busy}
            autoFocus={isNew}
            onChange={(text) => {
              if (!writable || busy) return;
              if (!stale && !save.isIdle) save.reset();
              setDraft(
                !isNew && text === original
                  ? undefined
                  : { path, attempt, original: source, text },
              );
            }}
            onSave={write}
          />
        ) : source ? (
          <div className="min-h-0 flex-1 overflow-auto">
            <FileViewer key={path} path={path} file={source} />
          </div>
        ) : file.isError ? (
          <QueryErrorNotice query={file} />
        ) : (
          <p role="status" className="p-4 text-sm text-muted-foreground">
            Loading file…
          </p>
        )}
      </div>
      {creating && canWrite && (
        <NewFile
          paths={paths}
          onClose={() => setCreating(false)}
          onCreate={(path) => {
            save.reset();
            setDraft({ path, text: "", attempt });
            setShowFile(true);
            setCreating(false);
          }}
        />
      )}
      {deletion && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) setDeletion(undefined);
          }}
        >
          <DialogContent closeButtonDisabled={busy}>
            <DialogHeader>
              <DialogTitle>Delete file?</DialogTitle>
              <DialogDescription className="break-all">
                This removes <strong>{deletion.path}</strong> from this task and
                requires a fresh review. Main stays unchanged.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                variant="outline"
                autoFocus
                disabled={busy}
                onClick={() => setDeletion(undefined)}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                disabled={!writable || busy || deletion.attempt !== attempt}
                onClick={() => save.mutate(deletion)}
              >
                Delete file
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {(!!next || blocker.status === "blocked") && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) cancel();
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {busy
                  ? "Saving changes…"
                  : draft
                    ? "Discard unsaved changes?"
                    : "Changes saved"}
              </DialogTitle>
              <DialogDescription className="break-all">
                {busy
                  ? "Wait for the file operation to finish."
                  : draft
                    ? "You’ll lose your edits to " + draft.path + "."
                    : "You can leave the editor."}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" autoFocus onClick={cancel}>
                Stay in editor
              </Button>
              {!busy && (
                <Button
                  variant={draft ? "destructive" : "default"}
                  onClick={discard}
                >
                  {draft ? "Discard changes" : "Continue"}
                </Button>
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
