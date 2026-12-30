import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type KeyboardEvent,
} from "react";
import {
  Braces,
  ChevronRight,
  File,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  Search,
  X,
} from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Input } from "@/components/ui/input";
import { ErrorNotice } from "@/shared/components";
import type { TreeUpload } from "./project-uploads";
import { ExplorerFrame } from "./explorer-frame";

type Node = {
  name: string;
  path: string;
  uploaded: boolean;
  children: Map<string, Node>;
};
function fileIcon(name: string) {
  if (/\.(?:json|ya?ml|toml|css)$/i.test(name)) return Braces;
  if (/\.(?:[cm]?[jt]sx?|go|html?|py|rs|sh)$/i.test(name)) return FileCode2;
  if (/\.(?:txt|md|rst)$/i.test(name)) return FileText;
  return File;
}

function navigateRows(event: KeyboardEvent<HTMLUListElement>) {
  const row = (event.target as HTMLElement).closest("button");
  if (!row) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
  const index = buttons.indexOf(row);
  let target: HTMLButtonElement | undefined;
  switch (event.key) {
    case "ArrowDown":
      target = buttons[index + 1];
      break;
    case "ArrowUp":
      target = buttons[index - 1];
      break;
    case "Home":
      target = buttons[0];
      break;
    case "End":
      target = buttons.at(-1);
      break;
    case "ArrowRight":
      if (row.ariaExpanded === "false") row.click();
      else if (row.ariaExpanded === "true") target = buttons[index + 1];
      break;
    case "ArrowLeft":
      if (row.ariaExpanded === "true") row.click();
      else
        target =
          row.closest("ul")?.closest("li")?.querySelector("button") ??
          undefined;
      break;
    default:
      return;
  }
  event.preventDefault();
  target?.focus();
}

type DirectoryProps = {
  paths?: string[];
  selected: string;
  onFile: (path: string) => void;
  heading?: string;
  loading: boolean;
  error: unknown;
  retry: () => void;
  uploads?: TreeUpload[];
  uploadPrefix?: string;
  onFolder?: (folder: string) => void;
};

export function PathBrowser({
  previewOpen,
  onBack,
  backLabel,
  preview,
  navigation,
  previewUploadFolder,
  ...props
}: DirectoryProps & {
  previewOpen?: boolean;
  onBack: () => void;
  backLabel?: string;
  preview: ReactNode;
  navigation: ReactNode;
  previewUploadFolder?: string;
}) {
  const directory = useFileDirectory(props);
  return (
    <ExplorerFrame
      selected={props.selected}
      previewOpen={previewOpen}
      previewUploadFolder={previewUploadFolder}
      onBack={onBack}
      backLabel={backLabel}
      navigation={navigation}
      preview={preview}
      directory={directory}
    />
  );
}

export function FileDirectory(props: DirectoryProps) {
  const directory = useFileDirectory(props);
  return directory((action) => action());
}

export function TreeFilter({
  label,
  value,
  onChange,
  type = "text",
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "search";
}) {
  const filterInput = useRef<HTMLInputElement>(null);
  return (
    <div className="tree-filter">
      <Search aria-hidden="true" className="filter-icon" />
      <Input
        ref={filterInput}
        type={type}
        aria-label={label}
        placeholder="Filter files"
        className="h-8 pr-8 pl-8 text-xs [&::-webkit-search-cancel-button]:hidden"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {value && (
        <TooltipButton
          size="icon-sm"
          variant="ghost"
          aria-label="Clear filter"
          onClick={() => {
            onChange("");
            filterInput.current?.focus();
          }}
        >
          <X aria-hidden="true" />
        </TooltipButton>
      )}
    </div>
  );
}

function useFileDirectory({
  paths,
  selected,
  onFile,
  heading,
  loading,
  error,
  retry,
  uploads,
  uploadPrefix,
  onFolder,
}: DirectoryProps) {
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLocaleLowerCase();
  const { empty, renderTree } = usePathTree({
    paths,
    selected,
    query,
    uploads,
    uploadPrefix,
    onFolder,
  });
  return (open: (action: () => void) => void) => (
    <div
      className="explorer-directory"
      data-upload-folder={uploadPrefix?.replace(/\/$/, "")}
    >
      {heading && (
        <p className="tree-context" title={heading}>
          {heading}
        </p>
      )}
      {(!!paths?.length || !!uploads?.length) && (
        <TreeFilter
          label="Filter repository files"
          value={filter}
          onChange={setFilter}
        />
      )}
      {loading && (
        <p role="status" className="px-4 text-sm">
          Loading files…
        </p>
      )}
      {!!error && <ErrorNotice error={error} onRetry={retry} />}
      {!loading && !error && empty && (
        <p className="px-4 text-xs text-muted-foreground">
          {query ? "No matching files." : "No files here yet."}
        </p>
      )}
      {renderTree((path) => open(() => onFile(path)))}
    </div>
  );
}

export function usePathTree({
  paths,
  selected,
  query,
  uploads,
  uploadPrefix,
  onFolder,
  fileInfo,
  current = "page",
}: Pick<
  DirectoryProps,
  "paths" | "selected" | "uploads" | "uploadPrefix" | "onFolder"
> & {
  query: string;
  fileInfo?: (path: string) => { label: string; badge?: ReactNode };
  current?: "page" | "true";
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [foldedMatches, setFoldedMatches] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (query) return;
    const parts = selected.split("/");
    if (parts.length < 2) return;
    const folders: string[] = [];
    while (parts.length > 1) {
      parts.pop();
      folders.push(parts.join("/"));
    }
    setExpanded((current) => new Set([...current, ...folders]));
  }, [selected, query]);
  useEffect(() => {
    setFoldedMatches(new Set());
  }, [query]);
  const tree = useMemo(() => {
    const root = new Map<string, Node>();
    function insert(path: string, uploaded: boolean) {
      if (query && !path.toLocaleLowerCase().includes(query)) return;
      let level = root;
      const parts = path.split("/");
      let prefix = "";
      for (const [index, name] of parts.entries()) {
        prefix = prefix ? prefix + "/" + name : name;
        const leaf = index === parts.length - 1;
        const key = leaf ? "file:" + name : "folder:" + name;
        let node = level.get(key);
        if (!node) {
          node = {
            name,
            path: prefix,
            uploaded: leaf && uploaded,
            children: new Map(),
          };
          level.set(key, node);
        }
        level = node.children;
      }
    }
    for (const path of paths ?? []) insert(path, false);
    for (const file of uploads ?? []) insert(file.path, true);
    return root;
  }, [paths, uploads, query]);
  function rows(
    nodes: Map<string, Node>,
    onFile: (path: string) => void,
    depth = 0,
  ): ReactNode {
    return Array.from(nodes.values())
      .sort(
        (a, b) =>
          Number(!!b.children.size) - Number(!!a.children.size) ||
          a.name.localeCompare(b.name),
      )
      .map((node) => {
        const folder = !!node.children.size,
          show = query
            ? !foldedMatches.has(node.path)
            : expanded.has(node.path);
        const info = !folder ? fileInfo?.(node.path) : undefined;
        const fullPath = (uploadPrefix ?? "") + node.path;
        const parent = fullPath.split("/").slice(0, -1).join("/");
        const Icon = folder
          ? show
            ? FolderOpen
            : Folder
          : fileIcon(node.name);
        return (
          <li key={(folder ? "folder:" : "file:") + node.path}>
            <button
              type="button"
              className="explorer-file"
              style={{ paddingInlineStart: 8 + depth * 12 }}
              data-upload-folder={
                uploadPrefix === undefined
                  ? undefined
                  : folder
                    ? fullPath
                    : parent
              }
              aria-label={info?.label}
              aria-current={
                !folder && selected === node.path ? current : undefined
              }
              aria-expanded={folder ? show : undefined}
              title={node.path}
              onClick={() => {
                if (!folder) {
                  onFile(node.path);
                  return;
                }
                if (uploadPrefix !== undefined)
                  onFolder?.(show ? parent : fullPath);
                const toggle = query ? setFoldedMatches : setExpanded;
                toggle((old) => {
                  const next = new Set(old);
                  if (next.has(node.path)) next.delete(node.path);
                  else next.add(node.path);
                  return next;
                });
              }}
            >
              {folder && (
                <ChevronRight
                  className={show ? "tree-chevron rotate-90" : "tree-chevron"}
                />
              )}
              <Icon
                className={folder ? "tree-folder" : "tree-document ml-4"}
                data-code={Icon === FileCode2 || Icon === Braces || undefined}
              />
              <span className="truncate">{node.name}</span>
              {info?.badge}
              {node.uploaded && (
                <small className="ml-auto text-xs text-muted-foreground">
                  Upload
                </small>
              )}
            </button>
            {folder && show && (
              <ul>{rows(node.children, onFile, depth + 1)}</ul>
            )}
          </li>
        );
      });
  }
  return {
    empty: !tree.size,
    renderTree: (onFile: (path: string) => void) => (
      <ul aria-label="Folder contents" onKeyDown={navigateRows}>
        {rows(tree, onFile)}
      </ul>
    ),
  };
}
