import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { mount, render, type Mounted } from "pele";
import { merge } from "node-diff3";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { request } from "@/shared/http";
import { ErrorNotice } from "@/shared/components";
import { BoardAnnotations } from "./board-annotations";
import { boardTargets, type DiagramSurface } from "./board-coordinates";
import { endpoint, type Room, type BoardPresence } from "./room-sync";
import { diagramOptions } from "@rendering/diagram-render";
import "./drawing-board.css";

export function DrawingBoard({
  diagramID,
  navigation,
  emptyRoom,
  deletedDuringEdit,
  room,
  presence,
  live,
  visible,
  project,
  theme,
  refresh,
  onDirty,
  selected,
  onSelect,
}: {
  room: Room;
  diagramID: string;
  navigation: ReactNode;
  emptyRoom: boolean;
  deletedDuringEdit: boolean;
  presence: BoardPresence;
  live: boolean;
  visible: boolean;
  project: string;
  theme: string;
  refresh: () => Promise<unknown>;
  onDirty: (dirty: boolean) => void;
  selected?: string;
  onSelect: (id?: string) => void;
}) {
  const saved = room.source ?? "";
  const [draft, setDraft] = useState<{ base: string; text: string } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>();
  const surface = useRef<HTMLDivElement>(null);
  const [scene, setScene] = useState<DiagramSurface | null>(null);
  const [noteDirty, setNoteDirty] = useState(false);

  const source = draft?.text ?? saved;
  const conflict =
    !deletedDuringEdit &&
    draft !== null &&
    saved !== draft.base &&
    saved !== draft.text;
  useEffect(() => {
    if (deletedDuringEdit) return;
    setDraft((current) => {
      if (!current || current.base === saved || current.text === saved)
        return current;
      const merged = merge(
        current.text.split("\n"),
        current.base.split("\n"),
        saved.split("\n"),
      );
      return merged.conflict
        ? current
        : { base: saved, text: merged.result.join("\n") };
    });
  }, [saved, deletedDuringEdit]);
  const diagram = useRef<Mounted | null>(null);
  useEffect(() => {
    onDirty(draft !== null || noteDirty);
  }, [draft, noteDirty, onDirty]);
  const hasSource = !!source.trim();
  useEffect(() => {
    const el = surface.current;
    if (!el || !hasSource) return;
    const mounted = mount(el, source, {
      ...diagramOptions,
      zoom: true,
      padding: 28,
      fontSize: 16,
      onError: () => setScene(null),
      onRender: ({ width, height }) => {
        const svg = el.querySelector<SVGSVGElement>("svg.pele");
        setScene(svg ? { svg, width, height } : null);
        for (const node of el.querySelectorAll(boardTargets)) {
          node.setAttribute("tabindex", "0");
          node.setAttribute("role", "button");
          node.setAttribute(
            "aria-label",
            "Discuss " + (node.textContent || node.getAttribute("data-id")),
          );
        }
      },
    });
    diagram.current = mounted;
    return () => {
      mounted.destroy();
      el.replaceChildren();
      diagram.current = null;
      setScene(null);
    };
  }, [hasSource]);
  useEffect(() => {
    const mounted = diagram.current;
    if (mounted && mounted.source !== source) mounted.update(source);
    if (
      selected &&
      !draft &&
      mounted &&
      !mounted.error &&
      !Array.from(surface.current?.querySelectorAll("[data-id]") ?? []).some(
        (n) => n.getAttribute("data-id") === selected,
      )
    ) {
      onSelect();
    }
    for (const node of surface.current?.querySelectorAll("[data-id]") ?? []) {
      node.classList.toggle(
        "board-selected",
        node.getAttribute("data-id") === selected,
      );
    }
  }, [source, selected]);
  useEffect(() => {
    if (visible) diagram.current?.refresh();
  }, [theme, visible]);
  function focus(target: EventTarget) {
    if (!(target instanceof Element)) return;
    const node = target.closest(boardTargets);
    if (node) onSelect(node.getAttribute("data-id") ?? undefined);
  }
  function edit(text: string) {
    setError(undefined);
    setDraft({ base: draft?.base ?? saved, text });
  }
  async function publish() {
    if (!draft || saving || conflict || deletedDuringEdit) return;
    setSaving(true);
    setError(undefined);
    try {
      if (new TextEncoder().encode(draft.text).length > 50000)
        throw new Error("Diagram source exceeds the 50 KB limit.");
      if (draft.text.trim()) render(draft.text, diagramOptions);
      await request(endpoint(project), {
        revision: room.revision,
        source: draft.text,
        diagram_id: diagramID || undefined,
      });
      await refresh();
      setDraft(null);
      onSelect();
    } catch (e) {
      setError(e);
      await refresh();
    } finally {
      setSaving(false);
    }
  }
  return (
    <section
      id="shared-diagram"
      tabIndex={-1}
      className="pele-board"
      aria-label="Shared whiteboard"
    >
      <header className="diagram-toolbar">
        {navigation}
        {draft && <strong>Diagram preview</strong>}
      </header>
      {deletedDuringEdit ? (
        <div className="board-start" role="status">
          <p>
            A teammate deleted this diagram.
            {draft && " You can copy your source before closing the draft."}
          </p>
          {!draft && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setNoteDirty(false)}
            >
              Close diagram
            </Button>
          )}
        </div>
      ) : emptyRoom ? (
        <div className="board-start">
          <h2>Diagram unavailable</h2>
          <p>Choose another diagram from the documentation index.</p>
        </div>
      ) : (
        <BoardAnnotations
          diagramID={diagramID}
          scene={hasSource ? scene : null}
          project={project}
          notes={room.notes ?? []}
          presence={presence}
          live={live}
          enabled={!draft}
          onEditSource={draft ? undefined : () => edit(saved)}
          visible={visible}
          refresh={refresh}
          onDirty={setNoteDirty}
          onFit={() => diagram.current?.zoom?.reset()}
        >
          {source.trim() ? (
            <div
              ref={surface}
              className="board-svg"
              onClick={(e) => focus(e.target)}
              onKeyDown={(e) => {
                if (
                  (e.key === "Enter" || e.key === " ") &&
                  (e.target as Element).closest("[data-id]")
                ) {
                  e.preventDefault();
                  focus(e.target);
                }
              }}
            />
          ) : (
            <div className="board-start">
              <p>
                {draft
                  ? "Add Mermaid source to preview the diagram."
                  : "Use Edit source to write Mermaid or Edit with AI to describe the diagram."}
              </p>
            </div>
          )}
        </BoardAnnotations>
      )}
      {selected && (
        <div className="board-bar">
          <span>Discussion focus · {selected}</span>
          <TooltipButton
            size="icon-sm"
            variant="ghost"
            aria-label="Clear focus"
            onClick={() => onSelect()}
          >
            <X aria-hidden="true" />
          </TooltipButton>
        </div>
      )}
      {draft && (
        <div className="board-source">
          <label htmlFor="mermaid-source">Mermaid source</label>
          <Textarea
            id="mermaid-source"
            spellCheck={false}
            maxLength={50000}
            value={draft.text}
            disabled={saving}
            onChange={(e) => edit(e.target.value)}
          />
          {conflict && (
            <div role="status">
              <p>
                A teammate published a different diagram. Compare their source
                before publishing.
              </p>
              <pre>{saved}</pre>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setDraft({ ...draft, base: saved })}
              >
                Keep editing my version
              </Button>
            </div>
          )}
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={
                saving || conflict || deletedDuringEdit || draft.text === saved
              }
              onClick={() => void publish()}
            >
              {saving ? "Publishing…" : "Publish diagram"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => {
                setDraft(null);
                setError(undefined);
              }}
            >
              Cancel edit
            </Button>
          </div>
        </div>
      )}
      {!!error && <ErrorNotice error={error} />}
    </section>
  );
}
