import { useLayoutEffect, useRef, useState } from "react";
import { useLayoutPreference } from "./personal-work";

// The handle lives inside the panel header so it stays accessible when the
// task sheet scrolls. Keep drag updates local to avoid rerendering the diffs.
export function PanelResize({
  panel,
}: {
  panel: "description" | "discussion";
}) {
  const task = panel === "description";
  const min = task ? 680 : 300;
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; width: number } | undefined>(undefined);
  const [saved, save] = useLayoutPreference<number>(
    "panel-" + panel + "-width",
    0,
  );
  const [pending, setPending] = useState<number>();
  const [space, setSpace] = useState(0);
  const max = Math.max(min, Math.floor(space * (task ? 0.96 : 0.5)));
  const clamp = (value: number) => Math.max(min, Math.min(value, max));
  const initial = task
    ? 960
    : Math.min(410, Math.max(320, Math.round(space * 0.26)));
  const width = clamp(pending ?? (saved || initial));

  useLayoutEffect(() => {
    const element = handle.current!.closest<HTMLElement>(
      "[data-resizable-panel]",
    )!;
    const container = task ? document.documentElement : element.parentElement!;
    const measure = () => {
      setSpace(container.clientWidth);
      handle.current!.style.height = element.clientHeight + "px";
    };
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [task]);
  useLayoutEffect(() => {
    const element = handle.current!.closest<HTMLElement>(
      "[data-resizable-panel]",
    )!;
    if (space) element.style.setProperty("--panel-width", width + "px");
    return () => {
      element.style.removeProperty("--panel-width");
    };
  }, [space, width]);
  return (
    <div
      ref={handle}
      role="separator"
      aria-label={task ? "Resize task description" : "Resize review discussion"}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      aria-valuetext={width + " pixels"}
      tabIndex={0}
      title="Drag to resize, double-click to reset"
      className="panel-resize"
      onDoubleClick={() => save(0)}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 48 : 12;
        switch (event.key) {
          case "Home":
            save(min);
            break;
          case "End":
            save(max);
            break;
          case "ArrowLeft":
            save(clamp(width + step));
            break;
          case "ArrowRight":
            save(clamp(width - step));
            break;
          case "Enter":
            save(0);
            break;
          default:
            return;
        }
        event.preventDefault();
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width };
      }}
      onPointerMove={(event) => {
        if (
          drag.current &&
          event.currentTarget.hasPointerCapture(event.pointerId)
        )
          setPending(
            clamp(drag.current.width + drag.current.x - event.clientX),
          );
      }}
      onPointerUp={(event) => {
        if (
          !drag.current ||
          !event.currentTarget.hasPointerCapture(event.pointerId)
        )
          return;
        save(clamp(drag.current.width + drag.current.x - event.clientX));
        event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onLostPointerCapture={() => {
        drag.current = undefined;
        setPending(undefined);
      }}
    />
  );
}
