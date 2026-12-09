import {
  createContext,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Popover } from "radix-ui";
import { Workflow } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ReportSnippets } from "@/features/analysis/report-snippets";
import { useFullscreenPortal } from "@/shared/fullscreen";
import { diagramSnippet } from "./report-diagrams";
import type { DesignView, Room } from "./room-sync";

const DiagramsContext = createContext(new Map<string, DesignView>());
export const useDocumentDiagrams = () => useContext(DiagramsContext);

export function DocumentDiagrams({
  room,
  children,
}: {
  room: Room;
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
  return (
    <DiagramsContext.Provider value={views}>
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
  const diagrams = useDocumentDiagrams();
  const portal = useFullscreenPortal();
  const [open, setOpen] = useState(false);
  const inserted = useRef(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="report-insert-diagram"
          disabled={disabled}
        >
          <Workflow /> Insert diagram
        </Button>
      </Popover.Trigger>
      <Popover.Portal container={portal}>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={8}
          aria-label="Whiteboard diagrams"
          className="z-50 grid w-80 max-w-[calc(100vw-1rem)] max-h-[var(--radix-popover-content-available-height)] gap-2 overflow-auto rounded-md border bg-popover p-3 text-sm text-popover-foreground shadow-md"
          onCloseAutoFocus={(event) => {
            if (inserted.current) event.preventDefault();
            inserted.current = false;
          }}
        >
          <h3 className="font-medium">Whiteboard diagrams</h3>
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
                    <button
                      type="button"
                      aria-label={`Insert ${title}`}
                      className="flex min-w-0 flex-1 items-center gap-2 py-1 text-start hover:underline focus-visible:underline"
                      onClick={() => {
                        inserted.current = true;
                        setOpen(false);
                        insert(snippet);
                      }}
                    >
                      <Workflow className="size-4 shrink-0 text-muted-foreground" />
                      <span className="break-words min-w-0">{title}</span>
                    </button>
                  ),
                };
              })}
            />
          ) : (
            <p className="text-muted-foreground">
              Publish a diagram on the whiteboard to insert it here.
            </p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
