import html2canvas from "html2canvas";

type Region = { x: number; y: number; width: number; height: number };
type Drag = { id: number; x: number; y: number; box: HTMLDivElement };
type Anchor = {
  element: Element;
  x: number;
  y: number;
  width: number;
  height: number;
  path: string;
  box: HTMLDivElement;
  pin?: { width: number; height: number };
};

function install(origin: string) {
  const container = document.createElement("div");
  container.setAttribute("data-html2canvas-ignore", "");
  container.style.cssText =
    "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;overflow:hidden";
  const shadow = container.attachShadow({ mode: "open" });
  document.documentElement.append(container);
  const target = document.createElement("div");
  target.hidden = true;
  target.style.cssText =
    "position:absolute;transform:translate(-50%,-50%);width:16px;height:16px;border-radius:50%;border:3px solid #254ade;box-shadow:0 0 0 2px white,inset 0 0 0 2px white";
  shadow.append(target);
  const anchors = new Map<string, Anchor>();
  let drag: Drag | undefined;
  let nonce = "";
  let active = false;
  let placing = false;
  let frame = 0;

  function box() {
    const element = document.createElement("div");
    element.style.cssText =
      "position:absolute;box-sizing:border-box;border:2px solid #254ade;box-shadow:0 0 0 1px white;background:#4775ff22";
    shadow.append(element);
    return element;
  }
  function position(element: HTMLDivElement, region: Region) {
    Object.assign(element.style, {
      left: `${region.x}px`,
      top: `${region.y}px`,
      width: `${region.width}px`,
      height: `${region.height}px`,
    });
  }
  function paint() {
    frame = 0;
    for (const anchor of anchors.values()) {
      anchor.box.hidden =
        anchor.path !== location.pathname || !anchor.element.isConnected;
      if (anchor.box.hidden) continue;
      const rect = anchor.element.getBoundingClientRect();
      // A pin stays at the same point within a responsive element when the
      // note editor opens or the preview switches between phone and desktop.
      const x =
        rect.x +
        anchor.x * (anchor.pin?.width ? rect.width / anchor.pin.width : 1);
      const y =
        rect.y +
        anchor.y * (anchor.pin?.height ? rect.height / anchor.pin.height : 1);
      position(anchor.box, { ...anchor, x, y });
      if (anchor.pin && anchor.box.firstElementChild) {
        // Keep the pin's tip on the selected pixel, including near a viewport edge.
        const badge = anchor.box.firstElementChild as HTMLElement;
        const left = x + 26 > innerWidth;
        const below = y < 26;
        badge.style.transform = `translate(${left ? "-100%" : "0"}, ${below ? "0" : "-100%"})`;
        badge.style.borderRadius = "100%";
        badge.style.setProperty(
          `border-${below ? "top" : "bottom"}-${left ? "right" : "left"}-radius`,
          "0",
        );
      }
    }
  }
  function schedulePaint() {
    if (!frame) frame = requestAnimationFrame(paint);
  }
  function clearDrag() {
    drag?.box.remove();
    drag = undefined;
  }
  function region(start: Drag, end: PointerEvent): Region {
    const x = Math.max(0, Math.min(innerWidth, end.clientX));
    const y = Math.max(0, Math.min(innerHeight, end.clientY));
    return {
      x: Math.min(start.x, x),
      y: Math.min(start.y, y),
      width: Math.abs(start.x - x),
      height: Math.abs(start.y - y),
    };
  }
  function report(type: string, data: object = {}) {
    parent.postMessage({ type, nonce, ...data }, origin);
  }
  window.addEventListener("message", (event) => {
    if (event.source !== parent || event.origin !== origin) return;
    const data = event.data;
    if (data?.type === "workbench-review-pin") {
      if (
        active &&
        !placing &&
        !drag &&
        data.nonce === nonce &&
        !target.hidden
      ) {
        const rect = target.getBoundingClientRect();
        void pinAt(rect.x + rect.width / 2, rect.y + rect.height / 2);
      }
      return;
    }
    if (data?.type !== "workbench-review") return;
    if (typeof data.nonce !== "string" || !Array.isArray(data.areas)) return;
    nonce = data.nonce;
    active = data.enabled === true;
    container.style.pointerEvents = active ? "auto" : "none";
    container.style.touchAction = active ? "none" : "auto";
    container.style.cursor = active ? "crosshair" : "auto";
    target.hidden =
      !active ||
      !Number.isFinite(data.cursor?.x) ||
      !Number.isFinite(data.cursor?.y);
    if (!target.hidden) {
      target.style.left = data.cursor.x * 100 + "%";
      target.style.top = data.cursor.y * 100 + "%";
    }
    if (!active) clearDrag();
    for (const [id, anchor] of anchors)
      anchor.box.hidden = !data.areas.some(
        (area: { id: string }) => area.id === id,
      );
    data.areas.forEach(({ id, number }: { id: string; number: number }) => {
      const anchor = anchors.get(id);
      if (!anchor || !Number.isInteger(number)) return;
      if (!anchor.box.firstChild) {
        const label = document.createElement("span");
        label.style.cssText =
          "display:grid;place-items:center;width:22px;height:22px;color:white;background:#254ade;font:600 13px system-ui";
        if (anchor.pin) {
          anchor.box.style.background = "none";
          anchor.box.style.border = "0";
          anchor.box.style.boxShadow = "none";
          label.style.boxShadow = "0 0 0 2px white,0 1px 6px #0008";
        }
        anchor.box.append(label);
      }
      anchor.box.dataset.reviewArea = String(number);
      anchor.box.firstElementChild!.textContent = String(number);
    });
    for (const [id, anchor] of anchors) {
      if (anchor.box.hidden) {
        anchor.box.remove();
        anchors.delete(id);
      }
    }
    paint();
  });
  window.addEventListener(
    "scroll",
    () => {
      clearDrag();
      schedulePaint();
    },
    true,
  );
  window.addEventListener("resize", schedulePaint);
  window.addEventListener(
    "pointerdown",
    (event) => {
      if (!active || placing || drag || event.button !== 0 || !event.isPrimary)
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      drag = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        box: box(),
      };
      position(drag.box, region(drag, event));
    },
    true,
  );
  window.addEventListener(
    "pointermove",
    (event) => {
      if (drag?.id !== event.pointerId) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      position(drag.box, region(drag, event));
    },
    true,
  );
  window.addEventListener("pointercancel", clearDrag);
  window.addEventListener("blur", clearDrag);
  window.addEventListener(
    "click",
    (event) => {
      if (!active) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );
  window.addEventListener(
    "pointerup",
    (event) => {
      if (drag?.id !== event.pointerId) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const bounds = region(drag, event);
      clearDrag();
      if (bounds.width < 8 && bounds.height < 8)
        void pinAt(event.clientX, event.clientY);
      else if (bounds.width >= 8 && bounds.height >= 8)
        void capture(bounds, false);
    },
    true,
  );

  function pinAt(x: number, y: number) {
    return capture(
      {
        x: Math.min(innerWidth - 1, Math.max(0, x)),
        y: Math.min(innerHeight - 1, Math.max(0, y)),
        width: 1,
        height: 1,
      },
      true,
    );
  }

  async function capture(bounds: Region, pin: boolean) {
    const id = crypto.randomUUID();
    const path = location.pathname;
    const element =
      document
        .elementsFromPoint(
          bounds.x + bounds.width / 2,
          bounds.y + bounds.height / 2,
        )
        .find((candidate) => candidate !== container) ||
      document.documentElement;
    const rect = element.getBoundingClientRect();
    const padX = pin ? 136 : 40;
    const padY = pin ? 88 : 40;
    const left = Math.floor(Math.max(0, bounds.x - padX));
    const top = Math.floor(Math.max(0, bounds.y - padY));
    const width = Math.ceil(
      Math.min(innerWidth, bounds.x + bounds.width + padX) - left,
    );
    const height = Math.ceil(
      Math.min(innerHeight, bounds.y + bounds.height + padY) - top,
    );
    const request = nonce;
    placing = true;
    report("workbench-review-capturing");
    try {
      const image = await html2canvas(document.documentElement, {
        x: scrollX + left,
        y: scrollY + top,
        width,
        height,
        scrollX,
        scrollY,
        windowWidth: innerWidth,
        windowHeight: innerHeight,
        scale: Math.min(1, 1200 / Math.max(width, height)),
        logging: false,
        imageTimeout: 3000,
        useCORS: true,
      });
      if (!active || nonce !== request || location.pathname !== path) return;
      const url = image.toDataURL("image/jpeg", 0.8);
      if (!url.startsWith("data:image/jpeg;base64,") || url.length > 1_398_100)
        throw new Error("Image too large");
      anchors.set(id, {
        ...bounds,
        box: box(),
        pin: pin ? { width: rect.width, height: rect.height } : undefined,
        element,
        path,
        x: bounds.x - rect.x,
        y: bounds.y - rect.y,
      });
      report("workbench-review-area", {
        id,
        path,
        url,
        pin,
        outline: {
          x: (bounds.x - left) / width,
          y: (bounds.y - top) / height,
          width: bounds.width / width,
          height: bounds.height / height,
        },
      });
      paint();
    } catch {
      if (active && nonce === request) report("workbench-review-failed");
    } finally {
      placing = false;
    }
  }
}

const parentOrigin = document.currentScript?.getAttribute("data-parent-origin");
if (parentOrigin && parent !== window) install(parentOrigin);
