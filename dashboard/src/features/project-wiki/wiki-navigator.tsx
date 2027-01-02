import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type DragEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowDown,
  ArrowUp,
  FilePlus,
  ChevronsDownUp,
  ChevronsUpDown,
  ChevronRight,
  CircleAlert,
  Ellipsis,
  Folder,
  FolderOpen,
  FolderInput,
  FolderPlus,
  GripVertical,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Trash2,
  Workflow,
  X,
} from "lucide-react";
import {
  DiagramName,
  standaloneDiagram,
} from "@/features/design-room/diagram-page";
import { useDocumentDiagrams } from "@/features/design-room/document-diagrams";
import { TooltipButton } from "@/shared/tooltip-button";
import { SidebarTooltip } from "@/components/ui/tooltip";
import { Input } from "@/components/ui/input";
import { useLayoutPreference } from "@/features/work/personal-work";
import { useMediaQuery } from "@/shared/use-media-query";
import type { NoteInfo } from "./note-index";
import { PageIcon } from "./page-icon";
import { TreeMenu } from "./tree-menu";
import { ExportDocumentation } from "./export-documentation";
import { FolderForm } from "./folder-form";
import { OrganizeDialog, type Dialog } from "./organize-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ErrorNotice, QueryErrorNotice } from "@/shared/components";
import {
  diagramPath,
  movePage,
  planPath,
  parentFolder,
  wikiTree,
  type PageItem,
  type WikiFolder,
} from "./wiki-tree";
import type { useWikiLayout } from "./use-wiki-layout";

type Tree = ReturnType<typeof wikiTree>;
type Target = { folder: string; before?: string };

function preserveActionFocus(event: Event) {
  // A dialog or new tree row may already have focus when the menu finishes closing.
  if (document.activeElement !== document.body) event.preventDefault();
}

export function WikiNavigator({
  project,
  page,
  diagram,
  folder,
  visible,
  ref,
  tree,
  notes,
  layoutState,
  fileError,
  children,
}: {
  project: string;
  page?: string;
  diagram?: string;
  folder: string;
  visible: boolean;
  ref: React.Ref<{
    focusFolder: (path: string) => void;
    search: (query: string) => void;
  }>;
  tree: Tree;
  notes: Map<string, NoteInfo>;
  layoutState: ReturnType<typeof useWikiLayout>;
  fileError: boolean;
  children: ReactNode;
}) {
  const {
    layout,
    disabled,
    saving,
    save,
    query: layoutQuery,
    error,
    clearError,
  } = layoutState;
  const mobile = useMediaQuery("(max-width: 48rem)");
  const [panel, setPanel] = useLayoutPreference<"shown" | "hidden">(
    "wiki-panel",
    "shown",
  );
  const [mobileOpen, setMobileOpen] = useState(false);
  const expandedPanel = mobile ? mobileOpen : panel === "shown";
  const compact = !mobile && !expandedPanel;
  const toggleLabel = expandedPanel
    ? "Collapse wiki sidebar"
    : "Expand wiki sidebar";
  const newButton = useRef<HTMLButtonElement>(null);
  const [filter, setFilter] = useState<string | null>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(() => new Set<string>());
  const navigate = useNavigate();
  const [inline, setInline] = useState<string>();
  const [diagramFolder, setDiagramFolder] = useState<string>();
  const [dialog, setDialog] = useState<Dialog>();
  const [drag, setDrag] = useState("");
  const [drop, setDrop] = useState<{
    key: string;
    edge: "before" | "after" | "inside";
  }>();
  const [focusTarget, setFocusTarget] = useState<string>();
  const [status, setStatus] = useState("");
  const nav = useRef<HTMLElement>(null);
  const query = filter?.trim().toLocaleLowerCase() ?? "";
  const { createPage, disabled: diagramDisabled } = useDocumentDiagrams();
  const root = query
    ? wikiTree(tree.pages, query, layout, tree.planTitle, tree.diagrams, notes)
        .root
    : tree.root;
  // A closed parent can still have expanded descendants in memory.
  const foldersOpen = [...tree.root.children.values()].some((folder) =>
    expanded.has(folder.path),
  );
  const folderToggleLabel = foldersOpen
    ? "Collapse all folders"
    : "Expand all folders";
  const params = { projectId: project, section: "design" };

  function showSidebar() {
    if (mobile) setMobileOpen(true);
    else if (panel === "hidden") setPanel("shown");
  }

  function reveal(folder: string) {
    setExpanded((previous) => {
      const next = new Set(previous);
      for (
        let current = folder;
        current && current !== "docs";
        current = parentFolder(current)
      )
        next.add(current);
      return next;
    });
  }

  function focusFolder(folder: string) {
    setFilter(null);
    showSidebar();
    reveal(folder);
    setFocusTarget(folder);
  }

  // The file tree query may publish the saved layout after the dialog closes.
  useEffect(() => {
    if (!focusTarget || !tree.nodes.has(focusTarget)) return;
    const button = nav.current?.querySelector<HTMLButtonElement>(
      `[data-folder="${CSS.escape(focusTarget)}"]`,
    );
    if (!button) return;
    // Let the creation dialog release focus before handing it to the folder.
    const frame = requestAnimationFrame(() => {
      button.focus();
      setFocusTarget(undefined);
    });
    return () => cancelAnimationFrame(frame);
  }, [focusTarget, tree, expanded]);

  useImperativeHandle(ref, () => ({
    focusFolder,
    search(query) {
      showSidebar();
      setInline(undefined);
      setFilter(query);
      requestAnimationFrame(() =>
        nav.current
          ?.querySelector<HTMLInputElement>('input[type="search"]')
          ?.focus(),
      );
    },
  }));
  useEffect(() => {
    reveal(folder);
    setFilter(null);
    setInline(undefined);
  }, [page, diagram, folder]);
  useEffect(() => {
    if (!visible || (mobile && !mobileOpen) || query) return;
    const frame = requestAnimationFrame(() =>
      nav.current
        ?.querySelector('[aria-current="page"]')
        ?.scrollIntoView({ block: "nearest", inline: "nearest" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [page, diagram, folder, visible, compact, mobile, mobileOpen, query]);
  useEffect(() => setMobileOpen(false), [page, diagram]);
  useEffect(() => {
    if (compact) {
      setFilter(null);
      setInline(undefined);
    }
  }, [compact]);
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(""), 2400);
    return () => clearTimeout(timer);
  }, [status]);
  function open(next: Dialog) {
    clearError();
    setInline(undefined);
    setDialog(next);
  }
  function created(path: string) {
    setDialog(undefined);
    setInline(undefined);
    focusFolder(path);
    setStatus("Folder created");
  }
  useEffect(() => {
    if (!inline || saving) return;
    function dismiss(event: PointerEvent) {
      if (
        event.target instanceof Element &&
        !event.target.closest(".wiki-inline-create")
      ) {
        setInline(undefined);
        clearError();
      }
    }
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [inline, saving, clearError]);
  function cancelInline() {
    clearError();
    setInline(undefined);
    if (inline === "docs") newButton.current?.focus();
    else if (inline) focusFolder(inline);
  }
  async function move(path: string, target: Target) {
    const next = movePage(layout, tree, path, target.folder, target.before);
    if (await save(next)) {
      reveal(target.folder);
      setFilter(null);
      setDialog(undefined);
      setStatus("Page order saved");
    }
  }

  function dropProps(folder: string, row?: string, next?: string) {
    const key = row ?? folder;
    const edge = (event: DragEvent<HTMLElement>) => {
      if (!row) return "inside";
      const box = event.currentTarget.getBoundingClientRect();
      return event.clientY < box.top + box.height / 2 ? "before" : "after";
    };
    return {
      onDragOver: (e: DragEvent<HTMLElement>) => {
        if (!drag || disabled || query) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        const position = edge(e);
        if (drop?.key !== key || drop.edge !== position)
          setDrop({ key, edge: position });
      },
      onDrop: (e: DragEvent<HTMLElement>) => {
        if (!drag || disabled || query) return;
        e.preventDefault();
        if (row !== drag)
          void move(drag, {
            folder,
            before: edge(e) === "before" ? row : next,
          });
        setDrag("");
        setDrop(undefined);
      },
      onDragLeave: (e: DragEvent<HTMLElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null))
          setDrop(undefined);
      },
      "data-drop": drop?.key === key ? drop.edge : undefined,
    };
  }

  function newPage(parent: string) {
    setMobileOpen(false);
    void navigate({
      to: "/projects/$projectId/$section",
      params,
      search: (prev) => ({
        thread: prev.thread,
        view: "report",
        page: parent === "docs" ? "new" : "new/" + parent,
      }),
    });
  }

  function tip(label: string, control: ReactElement) {
    return compact ? (
      <SidebarTooltip label={label}>{control}</SidebarTooltip>
    ) : (
      control
    );
  }

  function link(item: PageItem) {
    const target = item.path === planPath ? undefined : item.path;
    const selected = item.diagram
      ? diagram === item.diagram
      : !diagram && page === target;
    return (
      <Link
        to="/projects/$projectId/$section"
        params={params}
        search={({ thread }) =>
          item.diagram
            ? { thread, ...standaloneDiagram(item.diagram, page) }
            : { thread, view: "report", page: target }
        }
        resetScroll={item.diagram ? false : undefined}
        activeOptions={{ exact: true, explicitUndefined: true }}
        aria-current={selected ? "page" : undefined}
        aria-label={compact ? item.title : undefined}
        aria-description={item.diagram ? "Diagram" : undefined}
        draggable={false}
        onClick={() => {
          setFilter(null);
          setMobileOpen(false);
        }}
      >
        <PageIcon icon={layout.icons?.[item.path]} diagram={item.diagram} />
        {!compact && <span title={item.title}>{item.title}</span>}
      </Link>
    );
  }

  function newDiagram(parent: string) {
    setInline(undefined);
    clearError();
    setDiagramFolder(parent);
  }

  async function placeDiagram(id: string) {
    if (!diagramFolder || diagramFolder === "docs") return;
    const siblings = tree.nodes.get(diagramFolder)?.pages ?? [];
    const order = {
      ...layout.order,
      [diagramFolder]: [...siblings.map((item) => item.path), diagramPath(id)],
    };
    // The drawing is already shared. A conflicting layout leaves it at the root.
    if (!(await save({ ...layout, order }))) showSidebar();
  }

  function creationActions(parent: string) {
    return (
      <>
        <DropdownMenuItem onSelect={() => newPage(parent)}>
          <FilePlus /> New page
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={diagramDisabled}
          onSelect={() => newDiagram(parent)}
        >
          <Workflow /> New diagram
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={disabled}
          onSelect={() => open({ kind: "create", path: parent })}
        >
          <FolderPlus /> {parent === "docs" ? "New folder" : "New subfolder"}
        </DropdownMenuItem>
      </>
    );
  }

  function actions(name: string, items: ReactNode) {
    if (compact) return null;
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <TooltipButton
            size="icon-sm"
            variant="ghost"
            className="wiki-more"
            aria-label={"Actions for " + name}
            disabled={disabled}
          >
            <Ellipsis aria-hidden="true" />
          </TooltipButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" onCloseAutoFocus={preserveActionFocus}>
          {items}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  function branch(node: WikiFolder): ReactNode {
    return (
      <ul data-parent={node.path}>
        {inline === node.path && (
          <li>
            <FolderForm
              inline
              tree={tree}
              state={layoutState}
              parent={node.path}
              close={cancelInline}
              created={created}
            />
          </li>
        )}
        {Array.from(node.children, ([name, child]) => {
          const openFolder = !!query || expanded.has(child.path);
          const Icon = openFolder ? FolderOpen : Folder;
          return (
            <li key={child.path}>
              <div
                className="wiki-row wiki-folder"
                data-parent={child.path}
                {...dropProps(child.path)}
              >
                {tip(
                  child.path.slice(5).split("/").join(" / "),
                  <button
                    type="button"
                    data-folder={child.path}
                    aria-label={name}
                    title={compact ? undefined : name}
                    aria-expanded={openFolder}
                    aria-disabled={!!query}
                    onClick={() => {
                      if (query) return;
                      setInline(undefined);
                      const next = new Set(expanded);
                      if (openFolder) next.delete(child.path);
                      else next.add(child.path);
                      setExpanded(next);
                    }}
                  >
                    <ChevronRight />
                    <Icon />
                    {!compact && <span title={name}>{name}</span>}
                  </button>,
                )}
                {actions(
                  name,
                  <>
                    {creationActions(child.path)}
                    {!child.count && !child.children.size && (
                      <DropdownMenuItem
                        variant="destructive"
                        onSelect={() =>
                          open({ kind: "remove", path: child.path })
                        }
                      >
                        <Trash2 />
                        Remove folder
                      </DropdownMenuItem>
                    )}
                  </>,
                )}
              </div>
              {openFolder && branch(child)}
            </li>
          );
        })}
        {node.pages.map((file, index) => {
          const name = file.title;
          const to = (before?: string) =>
            void move(file.path, { folder: node.path, before });
          return (
            <li key={file.path}>
              <div
                className="wiki-row wiki-leaf"
                data-page={file.path}
                data-parent={node.path}
                data-dragging={drag === file.path}
                draggable={!disabled && !query}
                onDragStart={(e) => {
                  if (disabled || query) {
                    e.preventDefault();
                    return;
                  }
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData(
                    "application/x-harbormaster-page",
                    file.path,
                  );
                  setDrag(file.path);
                }}
                onDragEnd={() => {
                  setDrag("");
                  setDrop(undefined);
                }}
                {...dropProps(
                  node.path,
                  file.path,
                  node.pages[index + 1]?.path,
                )}
              >
                {!compact && <GripVertical aria-hidden="true" />}
                {tip(
                  [...node.path.split("/").slice(1), name].join(" / "),
                  link(file),
                )}
                {actions(
                  name,
                  <>
                    <DropdownMenuItem
                      disabled={!!query || !index}
                      onSelect={() => to(node.pages[index - 1]?.path)}
                    >
                      <ArrowUp />
                      Move up
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={!!query || index === node.pages.length - 1}
                      onSelect={() => to(node.pages[index + 2]?.path)}
                    >
                      <ArrowDown />
                      Move down
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() => open({ kind: "move", path: file.path })}
                    >
                      <FolderInput />
                      Move page…
                    </DropdownMenuItem>
                  </>,
                )}
              </div>
            </li>
          );
        })}
        {!compact &&
          node.path !== "docs" &&
          inline !== node.path &&
          !node.count &&
          !node.children.size && <li className="wiki-blank">Empty folder</li>}
      </ul>
    );
  }

  return (
    <>
      <header
        className="wiki-heading"
        data-compact={compact}
        {...dropProps("docs")}
      >
        <TooltipButton
          size={mobile ? "sm" : "icon-sm"}
          variant={mobile ? "outline" : "ghost"}
          aria-expanded={expandedPanel}
          aria-label={mobile ? "Pages" : toggleLabel}
          aria-controls="wiki-pages"
          onClick={() => {
            setFilter(null);
            if (mobile) setMobileOpen(!mobileOpen);
            else setPanel(expandedPanel ? "hidden" : "shown");
          }}
        >
          {mobile ? (
            <>
              <PanelLeft aria-hidden="true" /> Pages
            </>
          ) : expandedPanel ? (
            <PanelLeftClose aria-hidden="true" />
          ) : (
            <PanelLeftOpen aria-hidden="true" />
          )}
        </TooltipButton>
        {!mobile && expandedPanel && <h2>{drag ? "Drop at root" : "Pages"}</h2>}
        <div className="wiki-tools">
          <TooltipButton
            ref={searchButton}
            size="icon-sm"
            variant="ghost"
            aria-label={filter === null ? "Search pages" : "Close search"}
            aria-expanded={filter !== null}
            onClick={() => {
              if (filter === null) {
                showSidebar();
                setFilter("");
              } else setFilter(null);
            }}
          >
            {filter === null ? (
              <Search aria-hidden="true" />
            ) : (
              <X aria-hidden="true" />
            )}
          </TooltipButton>
          <TooltipButton
            variant="ghost"
            size="icon-sm"
            aria-label={folderToggleLabel}
            disabled={!!query || !tree.root.children.size || !!inline}
            onClick={() => {
              if (mobile) setMobileOpen(true);
              setExpanded(
                new Set(
                  foldersOpen
                    ? []
                    : tree.folders.filter((path) => path !== tree.root.path),
                ),
              );
            }}
          >
            {foldersOpen ? (
              <ChevronsDownUp aria-hidden="true" />
            ) : (
              <ChevronsUpDown aria-hidden="true" />
            )}
          </TooltipButton>
          <ExportDocumentation
            project={project}
            current={tree.items.find(
              (item) =>
                item.path ===
                (diagram ? diagramPath(diagram) : (page ?? planPath)),
            )}
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <TooltipButton
                ref={newButton}
                size={compact ? "icon-sm" : "sm"}
                aria-label="New"
                tooltip="New page, diagram or folder"
              >
                <Plus aria-hidden="true" />
                {!compact && "New"}
              </TooltipButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              onCloseAutoFocus={preserveActionFocus}
            >
              {creationActions("docs")}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>
      <nav
        ref={nav}
        id="wiki-pages"
        hidden={mobile && !mobileOpen}
        data-compact={compact}
        className="wiki-pages"
        aria-label="Documentation pages"
      >
        {filter !== null && (
          <div className="wiki-search">
            <Search />
            <Input
              autoFocus
              type="search"
              aria-label="Find pages"
              placeholder="Find pages or diagrams"
              value={filter}
              onChange={(e) => {
                setInline(undefined);
                setFilter(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setFilter(null);
                  searchButton.current?.focus();
                }
              }}
            />
          </div>
        )}
        <TreeMenu
          tree={tree}
          disabled={disabled || !!inline}
          open={open}
          newFolder={(parent) => {
            showSidebar();
            clearError();
            setFilter(null);
            reveal(parent);
            setInline(parent);
          }}
          newPage={newPage}
          newDiagram={diagramDisabled ? undefined : newDiagram}
        >
          <div className="wiki-tree">
            {compact ? (
              (fileError || layoutQuery.isError || !!error) && (
                <TooltipButton
                  size="icon"
                  variant="ghost"
                  aria-label="Show wiki error"
                  onClick={showSidebar}
                >
                  <CircleAlert
                    className="text-destructive"
                    aria-hidden="true"
                  />
                </TooltipButton>
              )
            ) : (
              <>
                {children}
                <QueryErrorNotice query={layoutQuery} />
                {!!error &&
                  !dialog &&
                  !inline &&
                  (!layoutState.failedPage ||
                    layoutState.failedPage !== page) && (
                    <ErrorNotice error={error} onDismiss={clearError} />
                  )}
              </>
            )}
            {branch(root)}
            {!compact && !disabled && !root.count && !root.children.size && (
              <p role="status">No matching pages.</p>
            )}
          </div>
        </TreeMenu>
        <span className="sr-only" role="status">
          {saving ? "Saving…" : status}
        </span>
      </nav>
      {diagramFolder && (
        <DiagramName
          close={() => setDiagramFolder(undefined)}
          save={(title) => createPage(title, placeDiagram)}
        />
      )}
      {dialog && (
        <OrganizeDialog
          dialog={dialog}
          tree={tree}
          state={layoutState}
          move={move}
          close={() => {
            clearError();
            setDialog(undefined);
          }}
          created={created}
        />
      )}
    </>
  );
}
