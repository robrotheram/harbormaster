import {
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
  type CSSProperties,
} from "react";
import "@fontsource/kalam/latin-400.css";
import { defaultNoteColor, type BoardNote } from "./room-sync";

import {
  ArrowHandle,
  arrowSteps,
  type BoardPixel as Pixel,
} from "./arrow-handle";
type Size = { width: number; height: number };
const clamp = (n: number, min: number, max: number) =>
  Math.max(min, Math.min(n, max));

export function NoteTint({
  color,
  children,
}: {
  color?: string;
  children: ReactNode;
}) {
  const rgb = color?.slice(0, 7);
  const opacity = color?.length === 9 ? parseInt(color.slice(7), 16) / 255 : 1;
  return (
    <div
      className={rgb && rgb !== defaultNoteColor ? "note-tinted" : undefined}
      style={
        { "--note-color": rgb, "--note-opacity": opacity } as CSSProperties
      }
    >
      {children}
    </div>
  );
}

export function SketchArrow({ from, tip }: { from: Pixel; tip: Pixel }) {
  const dx = tip.left - from.left,
    dy = tip.top - from.top;
  const length = Math.hypot(dx, dy);
  if (length < 3) return null;
  // A bowed pen stroke and two uneven wings, aligned with the tangent at the tip.
  const bend = Math.min(length * 0.23, 52);
  const cx = from.left + dx * 0.47 - (dy / length) * bend;
  const cy = from.top + dy * 0.47 + (dx / length) * bend;
  const angle = Math.atan2(tip.top - cy, tip.left - cx);
  const wing = Math.min(12, length * 0.38);
  const head = (a: number, l: number) =>
    tip.left - Math.cos(a) * l + " " + (tip.top - Math.sin(a) * l);
  return (
    <svg
      className="sketch-arrow"
      width="100%"
      height="100%"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d={`M ${from.left} ${from.top} Q ${cx} ${cy} ${tip.left} ${tip.top}`}
      />
      <path
        d={`M ${head(angle - 0.48, wing)} L ${tip.left} ${tip.top} L ${head(angle + 0.54, wing * 0.89)}`}
      />
    </svg>
  );
}

function arrowStart(tip: Pixel, center: Pixel, { width, height }: Size) {
  const dx = tip.left - center.left,
    dy = tip.top - center.top;
  // Intersect the center-to-tip line with the paper edge, even for a wrapped note.
  const scale =
    1 / Math.max(Math.abs(dx) / (width / 2), Math.abs(dy) / (height / 2), 1);
  return { left: center.left + dx * scale, top: center.top + dy * scale };
}

function noteLayout(
  tip: Pixel,
  label: Pixel | undefined,
  board: Size,
  size: Size,
  fromCorner = false,
) {
  const { width, height } = size;
  const right = tip.left < board.width / 2,
    below = tip.top < board.height / 2;
  if (label && fromCorner) {
    // Keep the clicked corner fixed as the text grows inward from a board edge.
    const left = clamp(
      label.left < board.width / 2 ? label.left : label.left - width,
      0,
      board.width - width,
    );
    const top = clamp(
      label.top < board.height / 2 ? label.top : label.top - height,
      0,
      board.height - height,
    );
    return {
      left,
      top,
      center: { left: left + width / 2, top: top + height / 2 },
    };
  }
  const left = clamp(
    label ? label.left - width / 2 : tip.left + (right ? 43 : -43 - width),
    4,
    board.width - width - 4,
  );
  let top = clamp(
    label ? label.top - height / 2 : tip.top + (below ? 29 : -29 - height),
    4,
    board.height - height - 4,
  );
  // A saved label can cover its own target after the diagram reflows.
  if (
    tip.left >= left - 5 &&
    tip.left <= left + width + 5 &&
    tip.top >= top - 5 &&
    tip.top <= top + height + 5
  ) {
    top = clamp(
      tip.top + (below ? 24 : -height - 24),
      4,
      board.height - height - 4,
    );
  }
  const center = { left: left + width / 2, top: top + height / 2 };
  return { left, top, center };
}

export function SketchNote({
  note,
  tip,
  label,
  board,
  disabled,
  onOpen,
  onMove,
  onRetarget,
  children,
}: {
  note: BoardNote;
  tip: Pixel & { inView: boolean };
  label?: Pixel;
  children?: ReactNode;
  board: Size;
  disabled: boolean;
  onOpen: () => void;
  onMove: (center: Pixel, version: number) => Promise<void>;
  onRetarget: (
    tip: Pixel,
    center: Pixel,
    version: number,
  ) => Promise<void> | void;
}) {
  const paper = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ width: 90, height: 40 });
  const [tipPreview, setTipPreview] = useState<Pixel>();
  const [preview, setPreview] = useState<Pixel>();
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    center: Pixel;
    version: number;
  } | null>(null);
  const moved = useRef(false);
  const busy = useRef(false);
  useLayoutEffect(() => {
    const el = paper.current;
    if (!el) return;
    const measure = () => {
      const { width, height } = el.getBoundingClientRect();
      if (width && height)
        setSize((prev) =>
          prev.width === width && prev.height === height
            ? prev
            : { width, height },
        );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const { left, top, center } = noteLayout(
    tip,
    preview ?? label,
    board,
    size,
    !preview && note.label_point?.from_corner,
  );
  async function move(next: Pixel, version: number) {
    busy.current = true;
    setPreview(next);
    try {
      await onMove(next, version);
    } finally {
      busy.current = false;
      setPreview(undefined);
    }
  }
  function dragPosition(e: PointerEvent<HTMLButtonElement>) {
    const start = drag.current;
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x,
      dy = e.clientY - start.y;
    if (!moved.current && Math.hypot(dx, dy) < 5) return;
    moved.current = true;
    return { left: start.center.left + dx, top: start.center.top + dy };
  }
  function cancelDrag() {
    if (!drag.current) return;
    drag.current = null;
    setPreview(undefined);
  }
  const end = tipPreview ?? tip;
  return (
    <NoteTint color={note.color}>
      {tip.inView && (
        <>
          <SketchArrow from={arrowStart(end, center, size)} tip={end} />
          <ArrowHandle
            tip={end}
            name={note.text || "Blank note"}
            version={note.version}
            disabled={disabled}
            onPreview={setTipPreview}
            onDrop={(point, version) => onRetarget(point, center, version)}
          />
        </>
      )}
      <div
        ref={paper}
        className="sketch-note"
        style={{ left, top }}
        data-editing={!!children}
      >
        <svg
          className="sketch-paper"
          viewBox="0 0 180 80"
          preserveAspectRatio="none"
          aria-hidden="true"
          focusable="false"
        >
          <path
            className="sketch-sheet"
            d="M3 4 Q47 1 93 3 L175 2 Q178 25 177 61 L161 77 Q89 76 4 78 Q1 48 3 4Z"
          />
          <path className="sketch-fold" d="M161 77 Q165 67 162 62 L177 61 Z" />
          <path className="sketch-pencil" d="M7 6 Q76 3 131 5 M6 73 L5 40" />
        </svg>
        <button
          type="button"
          className="annotation-sticky"
          disabled={disabled || !!children}
          aria-label={"Open note: " + (note.text || "Blank note")}
          title={note.text + "\nDrag or use the arrow keys to move this note."}
          aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
          onPointerDown={(e) => {
            if (busy.current || drag.current || e.button !== 0) return;
            drag.current = {
              id: e.pointerId,
              x: e.clientX,
              y: e.clientY,
              center,
              version: note.version,
            };
            moved.current = false;
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const pos = dragPosition(e);
            if (pos) setPreview(pos);
          }}
          onPointerUp={(e) => {
            const start = drag.current;
            if (!start || e.pointerId !== start.id) return;
            const pos = dragPosition(e);
            drag.current = null;
            if (pos)
              void move(
                noteLayout(tip, pos, board, size).center,
                start.version,
              );
          }}
          onPointerCancel={cancelDrag}
          onLostPointerCapture={cancelDrag}
          onClick={(e) => {
            if (!busy.current && (!e.detail || !moved.current)) onOpen();
          }}
          onKeyDown={(e) => {
            const delta = arrowSteps[e.key];
            if (!delta) return;
            e.preventDefault();
            if (!busy.current && !drag.current)
              void move(
                noteLayout(
                  tip,
                  { left: center.left + delta[0], top: center.top + delta[1] },
                  board,
                  size,
                ).center,
                note.version,
              );
          }}
        >
          <span>{note.text || "Write a note…"}</span>
        </button>
        {children}
      </div>
    </NoteTint>
  );
}
