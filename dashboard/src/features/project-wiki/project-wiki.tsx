import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { FileText, PanelLeft, Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorNotice } from "@/shared/components";
import { projectFileTreeOptions } from "@/features/project-files/api";
import { WikiPage } from "./wiki-page";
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
  const files = useQuery({
    ...projectFileTreeOptions(project),
    enabled: visible,
    refetchInterval: 15000,
  });
  const pages = (files.data ?? []).filter(
    (f) => f.path.startsWith("docs/") && /\.(md|markdown)$/i.test(f.name),
  );
  const entry = pages.find((f) => f.path === page);
  const lastEntry = useRef(entry);
  useEffect(() => {
    if (entry || lastEntry.current?.path !== page) lastEntry.current = entry;
  }, [entry, page]);
  const openEntry =
    entry ?? (lastEntry.current?.path === page ? lastEntry.current : undefined);
  const query = filter.trim().toLocaleLowerCase();
  const links = [
    { path: undefined, title: "Design plan" },
    ...pages.map((f) => ({
      path: f.path,
      title: f.path.slice(5).replace(/\.(md|markdown)$/i, ""),
    })),
  ].filter((f) => f.title.toLocaleLowerCase().includes(query));
  const params = { projectId: project, section: "design" };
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
            <PanelLeft /> <span>Pages</span>
          </Button>
          <Button size="sm" asChild>
            <Link
              to="/projects/$projectId/$section"
              params={params}
              search={(prev) => ({
                thread: prev.thread,
                view: "report",
                page: "new",
              })}
              onClick={() => setBrowse(false)}
            >
              <Plus /> New page
            </Link>
          </Button>
        </header>
        <nav
          id="wiki-pages"
          className="wiki-pages"
          aria-label="Documentation pages"
        >
          <div className="wiki-search">
            <Search />
            <Input
              aria-label="Find pages"
              placeholder="Find a page…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
          <ul>
            {links.map((l) => (
              <li key={l.path ?? "design"}>
                <Link
                  to="/projects/$projectId/$section"
                  params={params}
                  search={(prev) => ({
                    thread: prev.thread,
                    view: "report",
                    page: l.path,
                  })}
                  activeOptions={{ exact: true, explicitUndefined: true }}
                  aria-current={page === l.path ? "page" : undefined}
                  onClick={() => setBrowse(false)}
                >
                  <FileText />
                  {l.title}
                </Link>
              </li>
            ))}
          </ul>
          {files.isError && (
            <ErrorNotice
              error={files.error}
              onRetry={() => void files.refetch()}
            />
          )}
          {files.isPending && <p role="status">Loading pages…</p>}
          {files.isSuccess && !links.length && <p>No matching pages.</p>}
        </nav>
        <div hidden={!!page} className="wiki-plan design-report-pane">
          {children}
        </div>
        {page && (
          <div className="wiki-reader" key={page}>
            {page === "new" || openEntry ? (
              <WikiPage
                project={project}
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
