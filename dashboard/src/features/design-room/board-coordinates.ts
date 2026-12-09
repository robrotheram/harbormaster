import type { BoardPoint } from "./room-sync";

export const boardTargets =
  ".pele-node[data-id], .pele-edge-label[data-id], .pele-cluster[data-id], .pele-rule[data-id]";
export type DiagramSurface = {
  svg: SVGSVGElement;
  width: number;
  height: number;
};
const unit = (n: number) => Math.min(1, Math.max(0, n));
function anchors(svg: SVGSVGElement, id: string) {
  return Array.from(
    svg.querySelectorAll('[data-id="' + CSS.escape(id) + '"]'),
  ).filter((el) => el.matches(boardTargets));
}
function insideDiagram(svg: SVGSVGElement, x: number, y: number) {
  const rect = svg.getBoundingClientRect();
  // SVG coordinate transforms can round points on the viewport boundary.
  return (
    x >= rect.left - 1 &&
    x <= rect.right + 1 &&
    y >= rect.top - 1 &&
    y <= rect.bottom + 1
  );
}
export function locate(
  paper: HTMLElement,
  scene: DiagramSurface | null,
  x: number,
  y: number,
  target: Element | null,
): BoardPoint {
  const box = paper.getBoundingClientRect(),
    matrix = scene?.svg.getScreenCTM();
  if (scene && matrix && insideDiagram(scene.svg, x, y)) {
    const p = new DOMPoint(x, y).matrixTransform(matrix.inverse());
    if (p.x >= 0 && p.x <= scene.width && p.y >= 0 && p.y <= scene.height) {
      const point: BoardPoint = { x: p.x / scene.width, y: p.y / scene.height };
      const el = target?.closest(boardTargets),
        id = el?.getAttribute("data-id");
      if (el && id && id.length <= 256 && scene.svg.contains(el)) {
        const rect = el.getBoundingClientRect();
        if (rect.width && rect.height) {
          point.anchor = id;
          point.instance = anchors(scene.svg, id).indexOf(el);
          point.u = unit((x - rect.left) / rect.width);
          point.v = unit((y - rect.top) / rect.height);
        }
      }
      return point;
    }
  }
  return {
    paper: true,
    x: unit((x - box.left) / box.width),
    y: unit((y - box.top) / box.height),
  };
}
export function projectPoint(
  paper: HTMLElement,
  scene: DiagramSurface | null,
  point: BoardPoint,
) {
  const box = paper.getBoundingClientRect();
  let x = point.x * box.width,
    y = point.y * box.height;
  let inView = true;
  if (!point.paper && scene) {
    const el = point.anchor
      ? anchors(scene.svg, point.anchor)[point.instance ?? 0]
      : undefined;
    const rect = el?.getBoundingClientRect(),
      matrix = scene.svg.getScreenCTM();
    if (rect?.width && rect.height) {
      x = rect.left - box.left + (point.u ?? 0) * rect.width;
      y = rect.top - box.top + (point.v ?? 0) * rect.height;
    } else if (matrix) {
      const p = new DOMPoint(
        point.x * scene.width,
        point.y * scene.height,
      ).matrixTransform(matrix);
      x = p.x - box.left;
      y = p.y - box.top;
    }
    // Zoom can put diagram coordinates outside its clipped SVG viewport.
    inView = insideDiagram(scene.svg, x + box.left, y + box.top);
  }
  return {
    left: x,
    top: y,
    inView,
  };
}
