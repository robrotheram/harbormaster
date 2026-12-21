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
import { diagramSnippet } from "./report-diagrams";
import { CreateDocumentDiagram } from "./create-document-diagram";
import { request } from "@/shared/http";
import { endpoint, type DesignView, type Room } from "./room-sync";

const DiagramsContext = createContext<{
  diagrams: Map<string, DesignView>;
  create: (title: string, source: string) => Promise<string>;
} | null>(null);
export const useDocumentDiagrams = () => useContext(DiagramsContext)!;

export function DocumentDiagrams({
  room,
  refresh,
  children,
}: {
  room: Room;
  refresh: () => Promise<unknown>;
  children: ReactNode;
}) {
  const { project_id, overview_title, source, diagrams } = room;
  const views = useMemo(() => {
    const published = [
      ...(overview_title === ""
        ? []
        : [{ id: "overview", title: overview_title ?? "Overview", source }]),
      ...(diagrams ?? []),
    ].filter((view) => view.source?.trim());
    return new Map(published.map((view) => [project_id + "/" + view.id, view]));
  }, [project_id, overview_title, source, diagrams]);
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
    <DiagramsContext.Provider value={{ diagrams: views, create }}>
      {children}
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
            aria-label="Whiteboard diagrams"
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
            <h3 className="font-medium">Whiteboard diagrams</h3>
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
                label="Whiteboard diagrams"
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
        <CreateDocumentDiagram
          create={create}
          close={() => {
            setCreating(false);
            trigger.current?.focus();
          }}
          insert={(id) => {
            setCreating(false);
            insert(diagramSnippet(id));
          }}
        />
      )}
    </>
  );
}
