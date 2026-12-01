import { decodeFilePreview, previewExcerpt } from "@/shared/file-content";
import { ExplorerFrame } from "./explorer-frame";
import { lazy, Suspense, useMemo, useState, type ReactNode } from "react";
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

const FileSource = lazy(async () => ({
  default: (await import("@/features/work/file-code")).FileSource,
}));

const MarkdownPreview = lazy(async () => ({
  default: (await import("@/shared/rendered-file")).MarkdownPreview,
}));
const SvgPreview = lazy(async () => ({
  default: (await import("@/shared/rendered-file")).SvgPreview,
}));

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
  controls,
  previewOpen,
}: DirectoryProps<T> & {
  preview: ReactNode;
  controls?: ReactNode;
  previewOpen?: boolean;
  onBack: () => void;
}) {
  return (
    <ExplorerFrame
      selected={selected}
      previewOpen={previewOpen}
      onBack={onBack}
      preview={preview}
      directory={(open) => (
        <>
          {controls}
          <DirectoryPane
            key={folder}
            {...{
              root,
              folder,
              items,
              selected,
              onFolder,
              onFile: (item: T) => open(() => onFile(item)),
              loading,
              error,
              retry,
              previous,
              next,
            }}
          />
        </>
      )}
    />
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
}: DirectoryProps<T>) {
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
    <div className="flex min-w-0 flex-col">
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
  sourcePicker,
  emptyTitle = "File preview",
  emptyHint = "Choose a file in the Explorer to open it here.",
  metadata,
  url,
  file,
  loading,
  error,
  action,
}: {
  path?: string;
  sourcePicker?: ReactNode;
  emptyTitle?: string;
  emptyHint?: string;
  metadata?: string;
  url?: string;
  file?: { text: string | null; blob: Blob };
  loading?: boolean;
  error?: unknown;
  action?: ReactNode;
}) {
  const [wrap, setWrap] = useState(false);
  const name = path?.split("/").at(-1);
  const [source, setSource] = useState(false);
  const text = file?.text;
  const svg = /\.svg$/i.test(name ?? "");
  const markdown = /\.(?:md|markdown)$/i.test(name ?? "");
  const canRender =
    !!file && (svg || (markdown && typeof text === "string" && !!text));
  const rendered = canRender && !source;
  const excerpt = useMemo(
    () => (rendered && markdown && text ? previewExcerpt(text) : undefined),
    [rendered, markdown, text],
  );
  return (
    <section
      aria-label="File preview"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto bg-muted/20"
    >
      {path ? (
        <>
          <div className="file-pane-toolbar">
            <h3 title={path}>
              <FileCode2 aria-hidden="true" />
              <span>{path}</span>
            </h3>
            {metadata && <small>{metadata}</small>}
            {canRender && (
              <div
                role="group"
                aria-label="File view"
                className="flex items-center rounded-md border p-0.5"
              >
                <Button
                  size="xs"
                  variant={rendered ? "secondary" : "ghost"}
                  aria-pressed={rendered}
                  onClick={() => setSource(false)}
                >
                  Preview
                </Button>
                <Button
                  size="xs"
                  variant={source ? "secondary" : "ghost"}
                  aria-pressed={source}
                  onClick={() => setSource(true)}
                >
                  Source
                </Button>
              </div>
            )}
            {typeof text === "string" && !rendered && (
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
                <a href={url} download={name}>
                  <Download aria-hidden="true" />
                  Download
                </a>
              </Button>
            )}
          </div>
          {sourcePicker}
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
          {!rendered && text === null && (
            <p className="p-5 text-sm text-muted-foreground">
              Download this file to open it.
            </p>
          )}
          {!rendered && text === "" && (
            <p className="p-5 text-sm text-muted-foreground">
              This file is empty.
            </p>
          )}
          {(rendered || !!text) && (
            <Suspense
              fallback={
                <p role="status" className="p-4 text-muted-foreground">
                  Opening file…
                </p>
              }
            >
              {rendered && svg && file ? (
                <SvgPreview blob={file.blob} name={name!} />
              ) : rendered ? (
                <MarkdownPreview text={excerpt ?? ""} />
              ) : (
                <FileSource
                  key={path}
                  path={path}
                  content={text ?? ""}
                  wrapLines={wrap}
                />
              )}
            </Suspense>
          )}
          {excerpt !== undefined && excerpt.length !== text?.length && (
            <p className="border-t px-4 py-2 text-xs text-muted-foreground">
              This preview shows the beginning of the document. Open Source to
              read every section.
            </p>
          )}
        </>
      ) : (
        <div className="source-placeholder">
          <span className="checkout-emblem" aria-hidden="true">
            <FolderOpen />
          </span>
          <h3>{emptyTitle}</h3>
          <p>{emptyHint}</p>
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

export async function readFilePreview(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal, cache: "no-store" });
  if (response.status === 409)
    throw new Error("The branch moved. Browse the branch again to continue.");
  if (response.status === 413)
    throw new Error("Repository files up to 16 MiB can be opened here.");
  if (!response.ok) throw new Error("The file could not be opened.");
  return decodeFilePreview(new Uint8Array(await response.arrayBuffer()));
}
