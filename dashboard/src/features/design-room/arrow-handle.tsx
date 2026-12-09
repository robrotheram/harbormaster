import { useRef, type PointerEvent } from "react";

export type BoardPixel = { left: number; top: number };

export const arrowSteps: Record<string, [number, number]> = {
  ArrowLeft: [-16, 0],
  ArrowRight: [16, 0],
  ArrowUp: [0, -16],
  ArrowDown: [0, 16],
};

export function ArrowHandle({
  tip,
  name,
  version,
  disabled,
  onPreview,
  onDrop,
}: {
  tip: BoardPixel;
  name: string;
  version: number;
  disabled?: boolean;
  onPreview: (point?: BoardPixel) => void;
  onDrop: (point: BoardPixel, version: number) => Promise<void> | void;
}) {
  const drag = useRef<
    | { id: number; tip: BoardPixel; x: number; y: number; version: number }
    | undefined
  >(undefined);
  const busy = useRef(false);
  async function drop(p: BoardPixel, v: number) {
    busy.current = true;
    try {
      await onDrop(p, v);
    } finally {
      busy.current = false;
      onPreview();
    }
  }
  function position(e: PointerEvent<HTMLButtonElement>) {
    const start = drag.current;
    if (!start || e.pointerId !== start.id) return;
    return {
      left: start.tip.left + e.clientX - start.x,
      top: start.tip.top + e.clientY - start.y,
    };
  }
  function cancel() {
    if (!drag.current) return;
    drag.current = undefined;
    onPreview();
  }
  return (
    <button
      type="button"
      className="note-arrow-handle"
      data-note-handle
      aria-label={"Move arrow tip: " + (name || "new note")}
      title="Drag the arrowhead or use the arrow keys to point elsewhere"
      aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
      style={{ left: tip.left, top: tip.top }}
      disabled={disabled}
      onPointerDown={(e) => {
        if (busy.current || drag.current || e.button !== 0) return;
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = {
          id: e.pointerId,
          tip,
          x: e.clientX,
          y: e.clientY,
          version,
        };
      }}
      onPointerMove={(e) => {
        const p = position(e);
        if (p) onPreview(p);
      }}
      onPointerUp={(e) => {
        const s = drag.current,
          p = position(e);
        if (!s || !p) return;
        drag.current = undefined;
        if (Math.hypot(p.left - s.tip.left, p.top - s.tip.top) > 2)
          void drop(p, s.version);
        else onPreview();
      }}
      onLostPointerCapture={cancel}
      onPointerCancel={cancel}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape" && drag.current) {
          e.stopPropagation();
          cancel();
          return;
        }
        const delta = arrowSteps[e.key];
        if (!delta) return;
        e.preventDefault();
        e.stopPropagation();
        if (!busy.current && !drag.current)
          void drop(
            { left: tip.left + delta[0], top: tip.top + delta[1] },
            version,
          );
      }}
    />
  );
}
