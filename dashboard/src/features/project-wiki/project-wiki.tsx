import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { WikiNavigator } from "./wiki-navigator";
import { useWikiLayout } from "./use-wiki-layout";
import { QueryErrorNotice } from "@/shared/components";
import { projectFileTreeOptions } from "@/features/project-files/api";
import { WikiPage } from "./wiki-page";
import { properties } from "./note-properties";
import { useNoteIndex } from "./use-note-index";
import { useDocumentDiagrams } from "@/features/design-room/document-diagrams";
import { diagramPath, parentFolder, planPath, wikiTree } from "./wiki-tree";
import "./wiki.css";

export type WikiNavigation = {
  project: string;
  tree: ReturnType<typeof wikiTree>;
  layoutState: ReturnType<typeof useWikiLayout>;
  index: ReturnType<typeof useNoteIndex>;
  focusFolder: (path: string) => void;
  search: (query: string) => void;
};

export default function ProjectWiki({
  project,
  visible,
  page,
  diagram,
  board,
  report,
  children,
}: {
  project: string;
  visible: boolean;
  page?: string;
  diagram?: string;
  board: ReactNode;
  report?: string;
  children: (navigation: WikiNavigation) => ReactNode;
}) {
  const [opened, setOpened] = useState(visible);
  useEffect(() => {
    if (visible) setOpened(true);
  }, [visible]);
  const nav = useRef<Pick<WikiNavigation, "focusFolder" | "search">>(null);
  const files = useQuery({
    ...projectFileTreeOptions(project),
    enabled: visible,
    refetchInterval: 15000,
  });
  const state = useWikiLayout(project, files.data, visible);
  const { pages: diagrams } = useDocumentDiagrams();
  const tree = useMemo(
    () =>
      wikiTree(
        files.data ?? [],
        "",
        state.layout,
        properties(report ?? "").title || "Design plan",
        diagrams,
      ),
    [files.data, state.layout, report, diagrams],
  );
  const index = useNoteIndex(project, tree, files.data, report, visible);
  const { pages } = tree;
  const entry = pages.find((f) => f.path === page);
  const lastEntry = useRef(entry);
  useEffect(() => {
    if (entry || lastEntry.current?.path !== page) lastEntry.current = entry;
  }, [entry, page]);
  const openEntry =
    entry ?? (lastEntry.current?.path === page ? lastEntry.current : undefined);
  const creating =
    page === "new" || page === "new-report" || page?.startsWith("new/docs/");
  const folder = openEntry
    ? (tree.locations.get(openEntry.path) ?? parentFolder(openEntry.path))
    : page?.startsWith("new/docs/")
      ? page.slice(4)
      : page
        ? "docs"
        : (tree.locations.get(planPath) ?? "docs");
  const navigation: WikiNavigation = {
    project,
    tree,
    index,
    layoutState: state,
    focusFolder: (path) => nav.current?.focusFolder(path),
    search: (query) => nav.current?.search(query),
  };
  return (
    <section aria-label="Project documentation" className="project-wiki">
      <div className="wiki-layout">
        <WikiNavigator
          ref={nav}
          project={project}
          page={page}
          diagram={diagram}
          visible={visible}
          folder={
            diagram
              ? (tree.locations.get(diagramPath(diagram)) ?? "docs")
              : folder
          }
          tree={tree}
          notes={index.notes}
          layoutState={state}
          fileError={files.isError}
        >
          <QueryErrorNotice query={files} />
          {(files.isPending || state.query.isFetching) && (
            <p role="status">Loading pages…</p>
          )}
        </WikiNavigator>
        {board}
        <div hidden={!!diagram} className="wiki-reader design-report-pane">
          {(opened || visible) && children(navigation)}
          {page &&
            (creating || openEntry ? (
              <WikiPage
                key={page}
                navigation={navigation}
                route={page}
                folder={folder}
                entry={openEntry}
                removed={!!openEntry && !entry}
              />
            ) : files.isError ? (
              <QueryErrorNotice query={files} />
            ) : files.isPending ? (
              <p role="status">Loading page…</p>
            ) : (
              <section className="wiki-empty">
                <h2>Page unavailable</h2>
                <p>Choose another page from the documentation index.</p>
              </section>
            ))}
        </div>
      </div>
    </section>
  );
}
