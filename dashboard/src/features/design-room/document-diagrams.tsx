import {
  createContext,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Popover } from "radix-ui";
import { Plus, Workflow } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Button } from "@/components/ui/button";
import { ReportSnippets } from "@/features/analysis/report-snippets";
import { useFullscreenPortal } from "@/shared/fullscreen";
import { diagramSnippet } from "@rendering/report-diagrams";
import { DiagramEditor } from "./diagram-editor";
import { request } from "@/shared/http";
import { endpoint, type DesignView, type Room } from "./room-sync";

type CreatePage = (
  title: string,
  place: (id: string) => Promise<void>,
) => Promise<boolean>;

const DiagramsContext = createContext<{
  project: string;
  pages: DesignView[];
  diagrams: Map<string, DesignView>;
  disabled: boolean;
  createPage: CreatePage;
  edit: (view: DesignView) => void;
  create: (title: string, source: string) => Promise<string>;
} | null>(null);
export const useDocumentDiagrams = () => useContext(DiagramsContext)!;

export function DocumentDiagrams({
  room,
  refresh,
  createPage,
  disabled,
  children,
}: {
  room: Room;
  refresh: () => Promise<unknown>;
  createPage: CreatePage;
  disabled: boolean;
  children: ReactNode;
}) {
  const { project_id, overview_title, source, diagrams } = room;
  const pages = useMemo(
    () => [
      ...(overview_title === ""
        ? []
        : [{ id: "overview", title: overview_title ?? "Overview", source }]),
      ...(diagrams ?? []),
    ],
    [overview_title, source, diagrams],
  );
  const views = useMemo(
    () =>
      new Map(
        pages
          .filter((view) => view.source?.trim())
          .map((view) => [project_id + "/" + view.id, view]),
      ),
    [project_id, pages],
  );
  const [editing, edit] = useState<DesignView>();
  async function update(view: DesignView, source: string) {
    try {
      await request(endpoint(project_id), {
        revision: room.revision,
        diagram_id: view.id === "overview" ? undefined : view.id,
        source,
      });
      edit(undefined);
    } finally {
      await refresh();
    }
  }
  async function create(title: string, source: string) {
    try {
      const saved = await request<{ diagram_id: string }>(
        endpoint(project_id),
        {
          revision: room.revision,
          new_diagram_title: title,
          source,
        },
      );
      return project_id + "/" + saved.diagram_id;
    } finally {
      await refresh();
    }
  }
  return (
    <DiagramsContext.Provider
      value={{
        project: project_id,
        pages,
        diagrams: views,
        create,
        edit,
        createPage,
        disabled,
      }}
    >
      {children}
      {editing && (
        <DiagramEditor
          view={editing}
          changed={
            views.get(project_id + "/" + editing.id)?.source !== editing.source
          }
          close={() => edit(undefined)}
          save={(_, source) => update(editing, source)}
        />
      )}
    </DiagramsContext.Provider>
  );
}

export function InsertDiagram({
  insert,
  disabled,
}: {
  insert: (block: string) => void;
  disabled: boolean;
}) {
  const { diagrams, create } = useDocumentDiagrams();
  const [creating, setCreating] = useState(false);
  const portal = useFullscreenPortal();
  const [open, setOpen] = useState(false);
  const inserted = useRef(false);
  const openingCreator = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <TooltipButton
            ref={trigger}
            size="icon-sm"
            variant="ghost"
            aria-label="Insert diagram"
            disabled={disabled}
          >
            <Workflow aria-hidden="true" />
          </TooltipButton>
        </Popover.Trigger>
        <Popover.Portal container={portal}>
          <Popover.Content
            align="start"
            sideOffset={6}
            collisionPadding={8}
            aria-label="Project diagrams"
            className="z-50 grid w-80 max-w-[calc(100vw-1rem)] max-h-[var(--radix-popover-content-available-height)] gap-2 overflow-auto rounded-md border bg-popover p-3 text-sm text-popover-foreground shadow-md"
            onCloseAutoFocus={(event) => {
              if (openingCreator.current) {
                event.preventDefault();
                openingCreator.current = false;
                setCreating(true);
              }
              if (inserted.current) event.preventDefault();
              inserted.current = false;
            }}
          >
            <h3 className="font-medium">Project diagrams</h3>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="justify-start"
              onClick={() => {
                openingCreator.current = true;
                setOpen(false);
              }}
            >
              <Plus /> Create diagram
            </Button>
            {diagrams.size ? (
              <ReportSnippets
                label="Project diagrams"
                items={[...diagrams].map(([id, { title }]) => {
                  const snippet = diagramSnippet(id);
                  return {
                    id,
                    title,
                    snippet,
                    content: (
                      <Button
                        variant="ghost"
                        type="button"
                        aria-label={`Insert ${title}`}
                        className="h-auto min-w-0 flex-1 justify-start gap-2 px-0 py-1 text-start font-normal whitespace-normal"
                        onClick={() => {
                          inserted.current = true;
                          setOpen(false);
                          insert(snippet);
                        }}
                      >
                        <Workflow className="size-4 shrink-0 text-muted-foreground" />
                        <span className="break-words min-w-0">{title}</span>
                      </Button>
                    ),
                  };
                })}
              />
            ) : (
              <p className="text-muted-foreground">
                No published diagrams yet.
              </p>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {creating && (
        <DiagramEditor
          close={() => {
            setCreating(false);
            trigger.current?.focus();
          }}
          save={async (name, source) => {
            const id = await create(name, source);
            setCreating(false);
            insert(diagramSnippet(id));
          }}
        />
      )}
    </>
  );
}
