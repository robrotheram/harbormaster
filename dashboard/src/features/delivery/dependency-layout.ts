import type { BoardCard } from "./board-api";

export const nodeWidth = 166;
export const nodeHeight = 86;
const gap = 38;
export const laneWidth = nodeWidth + gap;
const rowHeight = nodeHeight + 28;
const margin = 16;
const clearance = 24;

export function dependencyLayout(
  cards: ReadonlyMap<string, BoardCard>,
  focus: string,
  project: boolean,
) {
  const included = new Set<string>();
  const pending = !project
    ? [
        focus,
        ...[...cards.values()]
          .filter((card) => card.dependencies?.includes(focus))
          .map((card) => card.id),
      ]
    : [...cards.values()]
        .filter((card) => card.stage !== "archived" || card.id === focus)
        .map((card) => card.id);
  while (pending.length) {
    const id = pending.pop()!;
    if (included.has(id)) continue;
    included.add(id);
    pending.push(...(cards.get(id)?.dependencies || []));
  }
  const edges = [...included].flatMap((to) =>
    (cards.get(to)?.dependencies || []).map((from) => ({ from, to })),
  );
  const children = new Map<string, string[]>();
  const incoming = new Map([...included].map((id) => [id, 0]));
  for (const { from, to } of edges) {
    const list = children.get(from) || [];
    list.push(to);
    children.set(from, list);
    incoming.set(to, incoming.get(to)! + 1);
  }
  const lanes = new Map<string, number>();
  const queue = [...included].filter((id) => !incoming.get(id));
  for (let index = 0; index < queue.length; index++) {
    const id = queue[index];
    const lane = lanes.get(id) || 0;
    lanes.set(id, lane);
    for (const child of children.get(id) || []) {
      lanes.set(child, Math.max(lanes.get(child) || 0, lane + 1));
      const remaining = incoming.get(child)! - 1;
      incoming.set(child, remaining);
      if (remaining === 0) queue.push(child);
    }
  }
  const unresolved = [...included].filter((id) => incoming.get(id));
  let lastLane = 0;
  for (const id of queue) lastLane = Math.max(lastLane, lanes.get(id)!);
  for (const id of unresolved) lanes.set(id, queue.length ? lastLane + 1 : 0);
  const rows = new Map<number, number>();
  const ranked = [...included]
    .sort((a, b) => (cards.get(a)?.number || 0) - (cards.get(b)?.number || 0))
    .map((id) => {
      const lane = lanes.get(id) || 0;
      const row = rows.get(lane) || 0;
      rows.set(lane, row + 1);
      return { id, lane, row };
    });
  const rowCount = Math.max(1, ...rows.values());
  const firstY = (lane: number) =>
    clearance + ((rowCount - rows.get(lane)!) * rowHeight) / 2;
  const nodes = ranked.map(({ id, lane, row }) => ({
    id,
    lane,
    x: margin + lane * laneWidth,
    y: firstY(lane) + row * rowHeight,
  }));
  const positions = new Map(nodes.map((node) => [node.id, node]));
  const ports = new Map<string, { order: number; y: number }[]>();
  function port(key: string, y: number, order: number) {
    const point = { y: y + nodeHeight / 2, order };
    const group = ports.get(key) ?? [];
    group.push(point);
    ports.set(key, group);
    return point;
  }
  // Cross a skipped column in the gap nearest the middle of the edge.
  // Only bend in the space between columns, never underneath a node.
  const channels = new Map<string, { y: number }[]>();
  const routes = edges.map(({ from, to }) => {
    const a = positions.get(from)!;
    const b = positions.get(to)!;
    const loop = a.lane === b.lane;
    const via = [];
    for (let lane = a.lane + 1; lane < b.lane; lane++) {
      const first = firstY(lane);
      const row = Math.floor(((a.y + b.y) / 2 - first) / rowHeight);
      const point = {
        y: first + row * rowHeight + (nodeHeight + rowHeight) / 2,
      };
      const key = lane + ":" + row;
      const group = channels.get(key) ?? [];
      group.push(point);
      channels.set(key, group);
      via.push(point);
    }
    return {
      from,
      to,
      via,
      loop,
      x: a.x + nodeWidth,
      end: loop ? b.x + nodeWidth : b.x,
      startPort: port("out:" + from, a.y, via[0]?.y ?? b.y + nodeHeight / 2),
      endPort: port(
        (loop ? "out:" : "in:") + to,
        b.y,
        via.at(-1)?.y ?? a.y + nodeHeight / 2,
      ),
    };
  });
  // Give each connection its own endpoint and keep parallel paths apart.
  for (const group of ports.values()) {
    group.sort((a, b) => a.order - b.order);
    spread(group, 18, nodeHeight - 24);
  }
  for (const group of channels.values()) spread(group, 6, 18);
  const connections = routes.map(
    ({ from, to, x, end, startPort, endPort, via, loop }) => {
      let path = `M ${x} ${startPort.y}`;
      let y = startPort.y;
      for (const point of via) {
        path += curve(x, y, x + gap, point.y);
        x += laneWidth;
        path += ` H ${x}`;
        y = point.y;
      }
      path += curve(x, y, end, endPort.y);
      const arrow = `M ${end} ${endPort.y} l ${loop ? 6 : -6} -3.5 v 7 Z`;
      return { from, to, path, arrow };
    },
  );
  return {
    nodes,
    connections,
    unresolved,
    width:
      margin * 2 +
      Math.max(0, rows.size - 1) * laneWidth +
      nodeWidth +
      (unresolved.length ? 24 : 0),
    height: clearance * 2 + (rowCount - 1) * rowHeight + nodeHeight,
  };
}

function curve(x: number, y: number, endX: number, endY: number) {
  const bend = x === endX ? x + 32 : (x + endX) / 2;
  return ` C ${bend} ${y} ${bend} ${endY} ${endX} ${endY}`;
}

function spread(points: { y: number }[], spacing: number, available: number) {
  if (points.length < 2) return;
  const step = Math.min(spacing, available / (points.length - 1));
  points.forEach((point, i) => {
    point.y += (i - (points.length - 1) / 2) * step;
  });
}
