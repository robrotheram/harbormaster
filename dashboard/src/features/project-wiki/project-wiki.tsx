import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  PanelLeft,
  Plus,
  Search,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorNotice } from "@/shared/components";
import { projectFileTreeOptions } from "@/features/project-files/api";
import { WikiPage } from "./wiki-page";
import { pageName, parentFolder, wikiTree, type WikiFolder } from "./wiki-tree";
import "./wiki.css";

export default function ProjectWiki({
  project,
  visible,
  page,
  children,
}: {
  project: string;
  visible: boolean;
  page?: string;
  children: ReactNode;
}) {
  const [filter, setFilter] = useState("");
  const [browse, setBrowse] = useState(false);
  const [expanded, setExpanded] = useState(() => new Set<string>());
  const nav = useRef<HTMLElement>(null);
  const files = useQuery({
    ...projectFileTreeOptions(project),
    enabled: visible,
    refetchInterval: 15000,
  });
  const { root, pages, folders } = useMemo(
    () => wikiTree(files.data ?? []),
    [files.data],
  );
  const entry = pages.find((f) => f.path === page);
  const lastEntry = useRef(entry);
  useEffect(() => {
    if (entry || lastEntry.current?.path !== page) lastEntry.current = entry;
  }, [entry, page]);
  const openEntry =
    entry ?? (lastEntry.current?.path === page ? lastEntry.current : undefined);
  const query = filter.trim().toLocaleLowerCase();
  const tree = query ? wikiTree(pages, query).root : root;
  const showPlan = "design plan".includes(query);
  const params = { projectId: project, section: "design" };
  const creating =
    page === "new" || page === "new-folder" || page?.startsWith("new/docs/");
  const folder = openEntry
    ? parentFolder(openEntry.path)
    : page?.startsWith("new/docs/")
      ? page.slice(4)
      : "docs";
  function reveal(path: string) {
    setExpanded((previous) => {
      const next = new Set(previous);
      for (
        let current = path;
        current && current !== "docs";
        current = parentFolder(current)
      )
        next.add(current);
      return next;
    });
  }
  useEffect(() => {
    reveal(folder);
    setFilter("");
    setBrowse(false);
  }, [page, folder]);
  useEffect(() => {
    if (!visible || !page || query) return;
    const frame = requestAnimationFrame(() => {
      nav.current
        ?.querySelector('[aria-current="page"]')
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [page, folder, visible, query]);

  function focusFolder(path: string) {
    setFilter("");
    setBrowse(true);
    reveal(path);
    requestAnimationFrame(() => {
      nav.current
        ?.querySelector<HTMLButtonElement>(
          `[data-folder="${CSS.escape(path)}"]`,
        )
        ?.focus();
    });
  }

  function link(
    target: string | undefined,
    content: ReactNode,
    label?: string,
  ) {
    return (
      <Link
        to="/projects/$projectId/$section"
        params={params}
        search={(prev) => ({
          thread: prev.thread,
          view: "report",
          page: target,
        })}
        activeOptions={{ exact: true, explicitUndefined: true }}
        aria-current={page === target ? "page" : undefined}
        aria-label={label}
        title={label}
        onClick={() => setBrowse(false)}
      >
        {content}
      </Link>
    );
  }

  function branch(node: WikiFolder): ReactNode {
    return (
      <ul>
        {Array.from(node.children, ([name, child]) => {
          const open = !!query || expanded.has(child.path);
          const Chevron = open ? ChevronDown : ChevronRight;
          const Icon = open ? FolderOpen : Folder;
          return (
            <li key={child.path}>
              <div className="wiki-folder">
                <button
                  type="button"
                  data-folder={child.path}
                  aria-expanded={open}
                  aria-disabled={!!query}
                  onClick={() => {
                    if (query) return;
                    const next = new Set(expanded);
                    if (open) next.delete(child.path);
                    else next.add(child.path);
                    setExpanded(next);
                  }}
                >
                  <Chevron />
                  <Icon />
                  <span>{name}</span>
                  <small aria-hidden="true">{child.count}</small>
                </button>
                {link(
                  "new/" + child.path,
                  <Plus />,
                  "Add page to " + child.path.slice(5),
                )}
              </div>
              {open && branch(child)}
            </li>
          );
        })}
        {node.pages.map((file) => (
          <li key={file.path}>
            {link(
              file.path,
              <>
                <FileText />
                <span>{pageName(file.name)}</span>
              </>,
            )}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <section
      aria-label="Project documentation"
      className="project-wiki"
      data-browse={browse}
    >
      <div className="wiki-layout">
        <header className="wiki-heading">
          <h2>Pages</h2>
          <Button
            className="wiki-pages-toggle"
            size="sm"
            variant="outline"
            aria-expanded={browse}
            aria-label="Pages"
            aria-controls="wiki-pages"
            onClick={() => setBrowse(!browse)}
          >
            <PanelLeft /> Pages
          </Button>
          <Button variant="ghost" size="icon-sm" className="ml-auto" asChild>
            {link("new-folder", <FolderPlus />, "New folder")}
          </Button>
          <Button size="sm" asChild>
            {link(
              "new",
              <>
                <Plus /> New page
              </>,
            )}
          </Button>
        </header>
        <nav
          ref={nav}
          id="wiki-pages"
          className="wiki-pages"
          aria-label="Documentation pages"
        >
          <div className="wiki-search">
            <Search />
            <Input
              type="search"
              aria-label="Find pages"
              placeholder="Find pages or folders…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setFilter("");
              }}
            />
          </div>
          <div className="wiki-tree">
            {showPlan && (
              <div className="wiki-home">
                {link(
                  undefined,
                  <>
                    <BookOpen />
                    Design plan
                  </>,
                )}
              </div>
            )}
            {branch(tree)}
            {files.isError && (
              <ErrorNotice
                error={files.error}
                onRetry={() => void files.refetch()}
              />
            )}
            {files.isPending && <p role="status">Loading pages…</p>}
            {files.isSuccess && !tree.count && !showPlan && (
              <p role="status">No matching pages.</p>
            )}
            {files.isSuccess && !pages.length && !query && (
              <p>Choose New page to start your project wiki.</p>
            )}
          </div>
        </nav>
        <div hidden={!!page} className="wiki-plan design-report-pane">
          {children}
        </div>
        {page && (
          <div className="wiki-reader" key={page}>
            {creating || openEntry ? (
              <WikiPage
                project={project}
                route={page}
                folder={folder}
                folders={folders}
                pages={pages}
                focusFolder={focusFolder}
                entry={openEntry}
                removed={!!openEntry && !entry}
              />
            ) : files.isError ? (
              <ErrorNotice
                error={files.error}
                onRetry={() => void files.refetch()}
              />
            ) : files.isPending ? (
              <p role="status">Loading page…</p>
            ) : (
              <section className="wiki-empty">
                <h2>Page unavailable</h2>
                <p>Choose another page from the documentation index.</p>
              </section>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
