import { useRef, useState, type ReactNode } from "react";
import {
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Download,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  GitFork,
  Link2,
  Search,
  WrapText,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { ErrorNotice } from "@/shared/components";

export type BrowserEntry = { name: string; kind: string; size?: number };

type DirectoryProps<T extends BrowserEntry> = {
  root: string;
  folder: string;
  items: T[] | undefined;
  selected?: string;
  onFolder: (folder: string) => void;
  onFile: (item: T) => void;
  loading: boolean;
  error: unknown;
  retry: () => void;
  previous?: () => void;
  next?: () => void;
};

export function BrowserLayout<T extends BrowserEntry>({
  root,
  folder,
  items,
  selected,
  onFolder,
  onFile,
  loading,
  error,
  retry,
  previous,
  next,
  preview,
  onBack,
}: DirectoryProps<T> & { preview: ReactNode; onBack: () => void }) {
  const lastFile = useRef<HTMLElement | null>(null);
  const back = useRef<HTMLButtonElement>(null);
  return (
    <div className="file-browser dashboard-panel" data-preview={!!selected}>
      <DirectoryPane
        key={folder}
        hiddenOnMobile={!!selected}
        {...{
          root,
          folder,
          items,
          selected,
          onFolder,
          onFile: (item: T) => {
            lastFile.current = document.activeElement as HTMLElement;
            onFile(item);
            if (window.matchMedia("(max-width: 47.999rem)").matches)
              requestAnimationFrame(() => back.current?.focus());
          },
          loading,
          error,
          retry,
          previous,
          next,
        }}
      />
      <div className={cn("file-preview-pane", !selected && "max-md:hidden")}>
        {selected && (
          <div className="border-b px-2 py-1 md:hidden">
            <Button
              ref={back}
              size="sm"
              variant="ghost"
              onClick={() => {
                onBack();
                requestAnimationFrame(() => lastFile.current?.focus());
              }}
            >
              <ChevronLeft /> Back to files
            </Button>
          </div>
        )}
        {preview}
      </div>
    </div>
  );
}

function DirectoryPane<T extends BrowserEntry>({
  root,
  folder,
  items,
  selected,
  onFolder,
  onFile,
  loading,
  error,
  retry,
  previous,
  next,
  hiddenOnMobile,
}: DirectoryProps<T> & { hiddenOnMobile: boolean }) {
  const [filter, setFilter] = useState("");
  const parts = folder ? folder.split("/") : [];
  const entries = (items ?? [])
    .filter(({ name }) =>
      name.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()),
    )
    .toSorted(
      (a, b) =>
        Number(b.kind === "folder") - Number(a.kind === "folder") ||
        a.name.localeCompare(b.name),
    );
  return (
    <div
      className={cn(
        "flex min-h-0 min-w-0 flex-col md:border-r",
        hiddenOnMobile && "max-md:hidden",
      )}
    >
      <nav
        aria-label="Folder path"
        className="flex min-h-12 flex-wrap items-center gap-1 border-b px-3 py-2"
      >
        {parts.length > 0 && (
          <Button
            size="icon-sm"
            variant="ghost"
            title="Parent folder"
            aria-label="Parent folder"
            onClick={() => onFolder(parts.slice(0, -1).join("/"))}
          >
            <ArrowUp aria-hidden="true" />
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          aria-current={!folder ? "location" : undefined}
          onClick={() => onFolder("")}
          className="max-w-full truncate"
        >
          <FolderOpen aria-hidden="true" />
          {root}
        </Button>
        {parts.map((part, index) => (
          <div
            key={index}
            className="flex min-w-0 max-w-full items-center gap-1"
          >
            <ChevronRight
              className="size-3 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            {index === parts.length - 1 ? (
              <span
                aria-current="location"
                className="truncate px-1 text-sm font-medium"
                title={part}
              >
                {part}
              </span>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                className="min-w-0 truncate"
                onClick={() => onFolder(parts.slice(0, index + 1).join("/"))}
              >
                {part}
              </Button>
            )}
          </div>
        ))}
      </nav>
      <div className="border-b p-2.5">
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            aria-label="Filter files on this page"
            placeholder={
              previous || next ? "Filter this page" : "Filter by name"
            }
            className="h-8 pr-9 pl-8"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          {filter && (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Clear filter"
              className="absolute top-0 right-0"
              onClick={() => setFilter("")}
            >
              <X aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
      <div className="flex items-center justify-between border-b bg-muted/35 px-3 py-1.5 text-xs font-medium text-muted-foreground">
        <span>Name</span>
        <span>
          {filter.trim()
            ? `${entries.length} of ${items?.length ?? 0}`
            : items
              ? `${items.length} ${items.length === 1 ? "item" : "items"}`
              : ""}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {loading && (
          <p role="status" className="p-4 text-sm text-muted-foreground">
            Loading folder…
          </p>
        )}
        {!!error && (
          <div className="p-3">
            <ErrorNotice error={error} onRetry={retry} />
          </div>
        )}
        {items && !entries.length && !error && (
          <p className="p-4 text-sm text-muted-foreground">
            {filter.trim()
              ? "No items match this filter."
              : "This folder is empty."}
          </p>
        )}
        <ul aria-label="Folder contents" className="p-1.5">
          {entries.map((entry) => {
            const folderEntry = entry.kind === "folder";
            const file = entry.kind === "file";
            const Icon = folderEntry
              ? Folder
              : entry.kind === "symlink"
                ? Link2
                : entry.kind === "submodule"
                  ? GitFork
                  : FileText;
            return (
              <li key={entry.name}>
                <button
                  type="button"
                  disabled={!folderEntry && !file}
                  aria-pressed={file ? selected === entry.name : undefined}
                  className={cn(
                    "flex min-h-9 w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm outline-none enabled:hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:text-muted-foreground",
                    file &&
                      selected === entry.name &&
                      "bg-primary/10 font-medium enabled:hover:bg-primary/15",
                  )}
                  onClick={() =>
                    folderEntry
                      ? onFolder([folder, entry.name].filter(Boolean).join("/"))
                      : onFile(entry)
                  }
                >
                  <Icon
                    className={cn(
                      "size-4 shrink-0",
                      folderEntry ? "text-chart-2" : "text-muted-foreground",
                    )}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1 truncate" title={entry.name}>
                    {entry.name}
                  </span>
                  {folderEntry ? (
                    <ChevronRight
                      className="size-3.5 text-muted-foreground"
                      aria-hidden="true"
                    />
                  ) : (
                    <span className="shrink-0 text-xs font-normal text-muted-foreground">
                      {file
                        ? entry.size === undefined
                          ? ""
                          : formatBytes(entry.size)
                        : entry.kind}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
      {(previous || next) && (
        <div className="flex justify-between gap-2 border-t p-2">
          <Button
            size="sm"
            variant="ghost"
            disabled={!previous}
            onClick={previous}
          >
            <ChevronLeft aria-hidden="true" />
            Previous
          </Button>
          <Button size="sm" variant="ghost" disabled={!next} onClick={next}>
            Next
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>
      )}
    </div>
  );
}

export function FilePreview({
  path,
  metadata,
  url,
  text,
  loading,
  error,
  action,
}: {
  path?: string;
  metadata?: string;
  url?: string;
  text?: string | null;
  loading?: boolean;
  error?: unknown;
  action?: ReactNode;
}) {
  const [wrap, setWrap] = useState(false);
  const name = path?.split("/").at(-1);
  const lines = text?.split("\n");
  const previewLimit = 2000;
  const lineCount = Math.min(lines?.length ?? 0, previewLimit);
  return (
    <section
      aria-label="File preview"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto bg-muted/20"
    >
      {path ? (
        <>
          <div className="flex min-h-12 flex-wrap items-start justify-between gap-2 border-b bg-card px-3 py-2 sm:px-4">
            <div className="flex min-w-0 basis-full items-center gap-2.5 py-0.5 sm:flex-1">
              <span className="grid size-8 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
                <FileCode2 className="size-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h3 className="truncate text-sm font-semibold" title={name}>
                  {name}
                </h3>
                <p
                  className="truncate text-xs text-muted-foreground"
                  title={path}
                >
                  {path}
                  {metadata ? ` · ${metadata}` : ""}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {typeof text === "string" && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  type="button"
                  aria-label="Wrap lines"
                  title="Wrap lines"
                  aria-pressed={wrap}
                  className={wrap ? "bg-muted" : undefined}
                  onClick={() => setWrap(!wrap)}
                >
                  <WrapText aria-hidden="true" />
                </Button>
              )}
              {action}
              {url && (
                <Button asChild variant="outline" size="sm">
                  <a href={url} download>
                    <Download aria-hidden="true" />
                    Download
                  </a>
                </Button>
              )}
            </div>
          </div>
          {loading && (
            <p role="status" className="p-5 text-sm text-muted-foreground">
              Loading preview…
            </p>
          )}
          {!!error && (
            <div className="p-4">
              <ErrorNotice error={error} />
            </div>
          )}
          {text === null && (
            <p className="p-5 text-sm text-muted-foreground">
              Download this file to open it.
            </p>
          )}
          {text === "" && (
            <p className="p-5 text-sm text-muted-foreground">
              This file is empty.
            </p>
          )}
          {!!text && lines && (
            <div
              tabIndex={0}
              aria-label="File contents"
              className="min-h-0 flex-1 overflow-auto py-3 focus-visible:outline-2 focus-visible:outline-ring"
            >
              <pre className="overflow-visible rounded-none bg-transparent p-0 font-mono text-xs leading-6 [tab-size:4]">
                {lines.slice(0, lineCount).map((line, index) => (
                  <span
                    key={index}
                    className={cn(
                      "grid grid-cols-[3.5rem_minmax(0,1fr)]",
                      wrap ? "w-full" : "w-max min-w-full",
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className="border-r pr-3 text-right text-muted-foreground select-none"
                    >
                      {index + 1}
                    </span>
                    <span
                      className={cn(
                        "px-3",
                        wrap && "whitespace-pre-wrap [overflow-wrap:anywhere]",
                      )}
                    >
                      {line || "\u200b"}
                    </span>
                  </span>
                ))}
              </pre>
            </div>
          )}
          {lines && lines.length > previewLimit && (
            <p className="border-t px-4 py-2 text-xs text-muted-foreground">
              Showing the first {previewLimit.toLocaleString()} lines. Download
              the file to read the rest.
            </p>
          )}
        </>
      ) : (
        <div className="grid flex-1 place-content-center justify-items-center gap-2 p-6 text-center">
          <span className="grid size-11 place-items-center rounded-xl border bg-card text-muted-foreground">
            <FileText className="size-5" aria-hidden="true" />
          </span>
          <p className="text-sm text-muted-foreground">
            Select a file to preview it.
          </p>
        </div>
      )}
    </section>
  );
}

export function formatBytes(bytes: number) {
  return bytes < 1024
    ? `${bytes} B`
    : `${(bytes / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} KB`;
}

export async function readTextPreview(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal, cache: "no-store" });
  if (response.status === 409)
    throw new Error("The branch moved. Browse the branch again to continue.");
  if (response.status === 413)
    throw new Error("This file exceeds the 1 MiB browser limit.");
  if (!response.ok) throw new Error("The file could not be opened.");
  const bytes = await response.arrayBuffer();
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}
