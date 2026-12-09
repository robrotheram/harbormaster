import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  useEffectEvent,
} from "react";
import {
  Code2,
  Crosshair,
  MousePointer2,
  StickyNote,
  Trash2,
  PanelRight,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/shared/components";
import { APIError, request } from "@/shared/http";
import {
  endpoint,
  defaultLaserColor,
  defaultNoteColor,
  type BoardNote,
  type BoardPoint,
  type BoardPresence,
  type LaserEvent,
} from "./room-sync";

import { locate, projectPoint, type DiagramSurface } from "./board-coordinates";
import type { BoardPixel } from "./arrow-handle";
import { useBoardColor } from "./use-board-color";
import { BoardColorPicker } from "./board-color-picker";
import { NoteSidebar } from "./note-sidebar";
import { useNoteEditor } from "./use-note-editor";
import { NoteTint, SketchNote, SketchArrow } from "./sketch-note";

type Tool = "Select" | "Laser" | "Note";

export function BoardAnnotations({
  diagramID,
  children,
  scene,
  project,
  notes,
  presence,
  live,
  enabled,
  visible,
  refresh,
  onEditSource,
  onDirty,
  onFit,
}: {
  children: ReactNode;
  scene: DiagramSurface | null;
  project: string;
  diagramID: string;
  notes: BoardNote[];
  presence: BoardPresence;
  live: boolean;
  enabled: boolean;
  visible: boolean;
  refresh: () => Promise<unknown>;
  onEditSource?: () => void;
  onDirty: (dirty: boolean) => void;
  onFit: () => void;
}) {
  const paper = useRef<HTMLDivElement>(null);
  const sidebarId = useId();
  const [showNotes, setShowNotes] = useState(false);
  const [boardColor, setBoardColor] = useBoardColor();
  const [requestedNote, setRequestedNote] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>("Select");
  const editor = useNoteEditor(project, diagramID, refresh);
  const { draft, error } = editor;
  const [arrowPreview, setArrowPreview] = useState<{
    from: BoardPoint;
    tip: BoardPoint;
  }>();
  const [moveError, setMoveError] = useState<unknown>();
  const [local, setLocal] = useState<BoardPoint | null>(null);
  const [remote, setRemote] = useState<LaserEvent[]>([]);
  const [, redraw] = useState(0);
  const noteField = useRef<HTMLTextAreaElement>(null);
  const noteForm = useRef<HTMLFormElement>(null);
  const editing = draft !== null;
  const finishOutside = useEffectEvent(() => editor.finish());
  const pointLaser = useEffectEvent((point: BoardPoint) =>
    presence.point(point, boardColor, diagramID),
  );
  useEffect(() => {
    if (!editing) return;
    function outside(e: Event) {
      if (
        !(e.target instanceof Element) ||
        noteForm.current?.contains(e.target) ||
        e.target.closest("[data-note-handle], [data-note-control]")
      )
        return;
      finishOutside();
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, [editing]);
  useEffect(() => {
    if (!visible && editing) finishOutside();
  }, [editing, visible]);
  useEffect(() => {
    if (editing) noteField.current?.focus({ preventScroll: true });
  }, [editing]);
  useEffect(() => {
    onDirty(editor.dirty);
  }, [editor.dirty, onDirty]);

  useLayoutEffect(() => {
    const el = paper.current;
    if (!el) return;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        redraw((n) => n + 1);
      });
    };
    const resize = new ResizeObserver(update);
    resize.observe(el);
    const changes = new MutationObserver(update);
    if (scene) {
      resize.observe(scene.svg);
      changes.observe(scene.svg, {
        attributes: true,
        attributeFilter: ["viewBox", "width", "height", "style"],
      });
    }
    update();
    return () => {
      resize.disconnect();
      changes.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [scene, visible]);

  useEffect(() => {
    const peers = new Map<string, LaserEvent>(),
      timers = new Map<string, ReturnType<typeof setTimeout>>();
    const clear = () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      peers.clear();
    };
    const off = presence.subscribe((event) => {
      if (!event) {
        clear();
      } else {
        clearTimeout(timers.get(event.id));
        timers.delete(event.id);
        if (event.point && (event.diagram_id ?? "") === diagramID) {
          peers.set(event.id, event);
          timers.set(
            event.id,
            setTimeout(() => {
              peers.delete(event.id);
              timers.delete(event.id);
              setRemote([...peers.values()]);
            }, 2200),
          );
        } else peers.delete(event.id);
      }
      setRemote([...peers.values()]);
    });
    return () => {
      off();
      clear();
    };
  }, [presence, diagramID]);

  function startNote(point: BoardPoint, labelPoint?: BoardPoint) {
    setMoveError(undefined);
    editor.open({
      id: crypto.randomUUID(),
      version: 0,
      text: "",
      author: "",
      color: boardColor,
      point,
      label_point:
        labelPoint ??
        (point.anchor ? undefined : { ...point, from_corner: true }),
    });
    setTool("Select");
  }
  useEffect(() => {
    const el = paper.current;
    if (
      !el ||
      !enabled ||
      !visible ||
      editing ||
      tool === "Select" ||
      (tool === "Laser" && !live)
    )
      return;
    let pointer: number | null = null,
      current: BoardPoint | null = null,
      last = 0;
    let noteStart: { point: BoardPoint; x: number; y: number } | undefined;
    const position = (e: PointerEvent) =>
      locate(
        el,
        scene,
        e.clientX,
        e.clientY,
        document.elementFromPoint(e.clientX, e.clientY),
      );
    const stop = () => {
      if (pointer === null) return;
      const id = pointer;
      pointer = null;
      current = null;
      if (tool === "Laser") {
        setLocal(null);
        presence.point(null, undefined, diagramID);
      } else {
        noteStart = undefined;
        setArrowPreview(undefined);
      }
      if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
    };
    const down = (e: PointerEvent) => {
      if (
        e.button !== 0 ||
        pointer !== null ||
        (e.target instanceof Element &&
          e.target.closest("button,select,textarea,input,[data-overlay-ui]"))
      )
        return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const point = position(e);
      pointer = e.pointerId;
      el.setPointerCapture(pointer);
      if (tool === "Note") {
        noteStart = { point, x: e.clientX, y: e.clientY };
        return;
      }
      current = point;
      setLocal(point);
      pointLaser(point);
      last = performance.now();
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      current = position(e);
      if (noteStart) {
        setArrowPreview(
          Math.hypot(e.clientX - noteStart.x, e.clientY - noteStart.y) >= 6
            ? { from: noteStart.point, tip: current }
            : undefined,
        );
        return;
      }
      setLocal(current);
      if (performance.now() - last >= 50) {
        pointLaser(current);
        last = performance.now();
      }
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId === pointer) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const start = noteStart;
        const end = start && e.type === "pointerup" ? position(e) : undefined;
        stop();
        if (start && end) {
          if (Math.hypot(e.clientX - start.x, e.clientY - start.y) >= 6)
            startNote(end, start.point);
          else startNote(start.point);
        }
      }
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        stop();
        setTool("Select");
        return;
      }
      if (
        tool !== "Note" ||
        e.key !== "Enter" ||
        !(e.target instanceof Element) ||
        e.target.closest("button,select,[data-overlay-ui]")
      )
        return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const rect = e.target.getBoundingClientRect();
      startNote(
        locate(
          el,
          scene,
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
          e.target,
        ),
      );
    };
    const interval =
      tool === "Laser"
        ? setInterval(() => {
            if (current) pointLaser(current);
          }, 650)
        : undefined;
    el.addEventListener("pointerdown", down, true);
    el.addEventListener("pointermove", move, true);
    el.addEventListener("pointerup", up, true);
    el.addEventListener("pointercancel", up, true);
    el.addEventListener("lostpointercapture", stop);
    el.addEventListener("keydown", key, true);
    window.addEventListener("blur", stop);
    return () => {
      clearInterval(interval);
      el.removeEventListener("pointerdown", down, true);
      el.removeEventListener("pointermove", move, true);
      el.removeEventListener("pointerup", up, true);
      el.removeEventListener("pointercancel", up, true);
      el.removeEventListener("lostpointercapture", stop);
      el.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", stop);
      stop();
    };
  }, [enabled, visible, tool, live, presence, scene, editing, boardColor]);

  function openNote(n: BoardNote) {
    setMoveError(undefined);
    setTool("Select");
    editor.open(n);
  }
  // A sidebar selection waits for the current note's autosave before opening another.
  function selectFromSidebar(id: string) {
    setRequestedNote(id);
    if (draft && draft.id !== id) editor.finish();
  }
  const revealRequested = useEffectEvent(() => {
    if (!requestedNote) return;
    const note = notes.find((n) => n.id === requestedNote);
    if (!note || !enabled || !visible || error) {
      setRequestedNote(null);
    } else if (!draft) {
      if (
        paper.current &&
        !projectPoint(paper.current, scene, note.point).inView
      )
        onFit();
      openNote(note);
    } else if (draft.id === requestedNote) {
      noteField.current?.focus({ preventScroll: true });
      noteForm.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
      setRequestedNote(null);
    }
  });
  useEffect(() => {
    revealRequested();
  }, [requestedNote, draft?.id, notes, enabled, visible, error]);
  function labelPoint(center: { left: number; top: number }) {
    const el = paper.current!;
    const box = el.getBoundingClientRect();
    return locate(
      el,
      scene,
      box.left + center.left,
      box.top + center.top,
      null,
    );
  }
  function targetPoint(p: BoardPixel) {
    const el = paper.current!,
      box = el.getBoundingClientRect();
    const x = box.left + Math.max(0, Math.min(p.left, box.width - 1)),
      y = box.top + Math.max(0, Math.min(p.top, box.height - 1));
    const hit = document
      .elementsFromPoint(x, y)
      .find((node) => scene?.svg.contains(node));
    return locate(el, scene, x, y, hit ?? null);
  }
  async function moveNote(
    n: BoardNote,
    version: number,
    patch: { point?: BoardPoint; label_point?: BoardPoint },
  ) {
    setMoveError(undefined);
    try {
      await request(endpoint(project) + "/notes", {
        id: n.id,
        diagram_id: diagramID || undefined,
        version,
        ...patch,
      });
    } catch (e) {
      setMoveError(e);
    }
    await refresh();
  }
  const tools = [
    ["Select", MousePointer2],
    ["Laser", Crosshair],
    ["Note", StickyNote],
  ] as const;
  const shownTool = enabled && (tool !== "Laser" || live) ? tool : "Select";
  const displayedNotes =
    draft && !notes.some((n) => n.id === draft.id) ? [...notes, draft] : notes;
  return (
    <>
      <div className="annotation-tools">
        <div role="group" aria-label="Whiteboard tools">
          {tools.map(([name, Icon]) => (
            <Button
              key={name}
              size="sm"
              variant={shownTool === name ? "secondary" : "ghost"}
              aria-label={name}
              title={name === "Select" ? name : undefined}
              aria-pressed={shownTool === name}
              disabled={!enabled || editing || (name === "Laser" && !live)}
              onClick={() => {
                setTool(name);
                if (name === "Note")
                  paper.current?.focus({ preventScroll: true });
              }}
            >
              <Icon aria-hidden="true" />
              <span className="annotation-tool-name">{name}</span>
            </Button>
          ))}
        </div>
        <BoardColorPicker
          key={draft?.id ?? "personal"}
          label={draft ? "Note color" : "Your board color"}
          disabled={!enabled}
          value={draft ? (draft.color ?? defaultNoteColor) : boardColor}
          onChange={(color) => {
            setBoardColor(color);
            if (draft) editor.edit({ color });
          }}
        />
        <div
          className="board-view-actions"
          role="group"
          aria-label="Diagram source and notes"
        >
          {onEditSource && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label="Edit source"
              title="Edit source"
              disabled={editing || !enabled}
              onClick={onEditSource}
            >
              <Code2 aria-hidden="true" />
              <span className="board-source-label">Edit source</span>
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-expanded={showNotes}
            aria-controls={sidebarId}
            onClick={() => setShowNotes((open) => !open)}
          >
            <PanelRight aria-hidden="true" /> Notes
          </Button>
        </div>
      </div>
      {!!error && (
        <ErrorNotice
          error={error}
          onRetry={
            error instanceof APIError && error.status === 409
              ? undefined
              : editor.retry
          }
          onDismiss={() => editor.finish("discard")}
        />
      )}
      {!!moveError && (
        <ErrorNotice
          error={moveError}
          title="Could not move the note"
          message={
            moveError instanceof APIError && moveError.status === 409
              ? "A teammate changed this note. Check its latest position before moving it again."
              : undefined
          }
          onDismiss={() => setMoveError(undefined)}
        />
      )}
      <div className="board-workspace" data-sidebar={showNotes}>
        <div
          ref={paper}
          className="board-paper"
          data-tool={shownTool}
          tabIndex={shownTool === "Note" ? 0 : -1}
          onClickCapture={(e) => {
            if (
              (shownTool !== "Select" || editing) &&
              e.target instanceof Element &&
              e.target.closest("svg.pele")
            )
              e.stopPropagation();
          }}
          aria-label="Diagram canvas"
        >
          {children}
          {enabled && visible && paper.current && (
            <div className="annotation-overlay">
              {displayedNotes.map((saved) => {
                const active = draft?.id === saved.id ? draft : null;
                const n = active ?? saved;
                const el = paper.current!;
                const tip = projectPoint(el, scene, n.point);
                if (!tip.inView && !active) return null;
                return (
                  <SketchNote
                    key={n.id}
                    note={n}
                    tip={tip}
                    label={
                      n.label_point && projectPoint(el, scene, n.label_point)
                    }
                    board={{ width: el.clientWidth, height: el.clientHeight }}
                    disabled={editing && !active}
                    onOpen={() => openNote(n)}
                    onRetarget={(tip, center, version) => {
                      const patch = {
                        point: targetPoint(tip),
                        ...(!n.label_point && {
                          label_point: labelPoint(center),
                        }),
                      };
                      if (active) editor.edit(patch);
                      else return moveNote(n, version, patch);
                    }}
                    onMove={(center, version) =>
                      moveNote(n, version, { label_point: labelPoint(center) })
                    }
                  >
                    {active && (
                      <form
                        ref={noteForm}
                        data-overlay-ui
                        className="annotation-editor"
                        onSubmit={(e) => {
                          e.preventDefault();
                          editor.finish();
                        }}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing) return;
                          if (e.key === "Escape") {
                            e.preventDefault();
                            editor.finish("discard");
                          }
                        }}
                      >
                        <textarea
                          ref={noteField}
                          rows={1}
                          aria-label="Board note"
                          value={active.text}
                          maxLength={600}
                          placeholder="Write a note…"
                          onKeyDown={(e) => {
                            if (
                              e.key === "Enter" &&
                              !e.shiftKey &&
                              !e.nativeEvent.isComposing
                            ) {
                              e.preventDefault();
                              editor.finish();
                            }
                          }}
                          onChange={(e) =>
                            editor.edit({ text: e.target.value })
                          }
                        />
                        {active.version > 0 && (
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            className="note-delete"
                            aria-label="Delete note"
                            title="Delete note"
                            onClick={() => editor.finish("delete")}
                          >
                            <Trash2 aria-hidden="true" />
                          </Button>
                        )}
                      </form>
                    )}
                  </SketchNote>
                );
              })}
              {arrowPreview && (
                <NoteTint color={boardColor}>
                  <SketchArrow
                    from={projectPoint(paper.current, scene, arrowPreview.from)}
                    tip={projectPoint(paper.current, scene, arrowPreview.tip)}
                  />
                </NoteTint>
              )}
              {[
                ...remote,
                ...(local
                  ? [
                      {
                        id: "local",
                        author: "",
                        point: local,
                        color: boardColor,
                      },
                    ]
                  : []),
              ].map((laser) => {
                const pos =
                  laser.point &&
                  projectPoint(paper.current!, scene, laser.point);
                if (!pos?.inView) return null;
                return (
                  <div
                    key={laser.id}
                    className="annotation-laser"
                    data-local={laser.id === "local"}
                    style={
                      {
                        left: pos.left,
                        top: pos.top,
                        "--laser-color": laser.color ?? defaultLaserColor,
                      } as CSSProperties
                    }
                    aria-hidden="true"
                  >
                    {laser.author && <span>{laser.author}</span>}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        {showNotes && (
          <NoteSidebar
            id={sidebarId}
            notes={notes}
            draft={draft}
            disabled={!enabled || !!error}
            onSelect={selectFromSidebar}
          />
        )}
      </div>
    </>
  );
}
