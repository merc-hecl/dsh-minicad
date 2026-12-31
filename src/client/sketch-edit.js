import { useEffect, useMemo, useRef, useState } from "react";
import { arcGeometry, orderedRefs, sketchSolveInput } from "../shared/sketch.js";

export const length = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
export const rounded = n => Number(n.toFixed(6));
export function dimensionLabel(value, parameters) {
  if (typeof value === "number") return String(rounded(value));
  const number = parameters.get(value.parameter);
  return Number.isFinite(number) ? value.parameter + " = " + rounded(number) : value.parameter;
}

export const entitiesOf = drawing => new Map([...drawing.points, ...drawing.curves].map(e => [e.id, e]));
export const freshId = (items, prefix) => {
  const ids = new Set(items.map(item => item.id));
  let i = 1;
  while (ids.has(prefix + i)) i++;
  return prefix + i;
};
export const nextId = (drawing, prefix) => freshId([...drawing.points, ...drawing.curves, ...drawing.constraints], prefix);

export function arcEnd(center, start, cursor) {
  const ratio = length(center, start) / (length(center, cursor) || 1);
  return { x: center.x + ratio * (cursor.x - center.x), y: center.y + ratio * (cursor.y - center.y) };
}

export function draw(drawing, mode, positions, construction) {
  const next = structuredClone(drawing);
  const addPoint = p => {
    if (p.id) return p.id;
    const id = nextId(next, "P");
    next.points.push({ id, x: p.x, y: p.y });
    return id;
  };
  const curve = (kind, fields) => {
    const id = nextId(next, { line: "L", circle: "C", arc: "A" }[kind]);
    next.curves.push({ id, kind, ...fields, ...(construction && { construction }) });
    return id;
  };
  const [a, b, end] = positions;
  if (mode === "point") { addPoint(a); return next; }
  if (length(a, b) < 1e-6) return;
  const start = addPoint(a);
  if (mode === "circle") curve("circle", { center: start, radius: length(a, b) });
  if (mode === "arc") {
    const projected = arcEnd(a, b, end);
    if (length(a, end) < 1e-6 || length(b, projected) < 1e-6) return;
    const cross = (b.x - a.x) * (end.y - a.y) - (b.y - a.y) * (end.x - a.x);
    curve("arc", { center: start, start: addPoint(b), end: addPoint(end.id ? end : projected), clockwise: cross < 0 });
  }
  if (mode === "line") curve("line", { start, end: addPoint(b) });
  if (mode === "rectangle") {
    if (Math.abs(a.x - b.x) < 1e-6 || Math.abs(a.y - b.y) < 1e-6) return;
    const ids = [start, addPoint({ x: b.x, y: a.y }), addPoint(b), addPoint({ x: a.x, y: b.y })];
    ids.forEach((id, i) => {
      const edge = curve("line", { start: id, end: ids[(i + 1) % 4] });
      next.constraints.push({ id: nextId(next, "R"), kind: i % 2 ? "vertical" : "horizontal", refs: [edge] });
    });
  }
  return next;
}

export function removeEntities(drawing, selection) {
  const removed = new Set(selection);
  const endpoints = c => [c.center, c.start, c.end].filter(Boolean);
  const unused = new Set();
  const curves = drawing.curves.filter(c => {
    if (!removed.has(c.id) && !endpoints(c).some(id => removed.has(id))) return true;
    for (const point of endpoints(c)) unused.add(point);
    removed.add(c.id);
    return false;
  });
  const constraints = drawing.constraints.filter(r => !r.refs.some(id => removed.has(id)));
  for (const id of curves.flatMap(endpoints)) unused.delete(id);
  for (const id of constraints.flatMap(r => r.refs)) unused.delete(id);
  const points = drawing.points.filter(p => !removed.has(p.id) && (p.fixed || !unused.has(p.id)));
  return { points, curves, constraints };
}

export function measure(kind, refs, entities) {
  const [a, b] = orderedRefs(kind, refs, entities).map(id => entities.get(id));
  if (kind === "x" || kind === "y") return a[kind];
  if (kind === "dx") return b.x - a.x;
  if (kind === "dy") return b.y - a.y;
  if (kind === "distance") return b ? length(a, b) : length(entities.get(a.start), entities.get(a.end));
  const radius = a.radius ?? arcGeometry(a, entities).radius;
  return kind === "radius" ? radius : radius * 2;
}

export function useSketchSolve(request, target, drawing, drag) {
  const { projectId, modelFile, expectedRevision } = target;
  const query = useMemo(() => ({ projectId, modelFile, expectedRevision, ...sketchSolveInput(drawing, drag) }),
    [projectId, modelFile, expectedRevision, drawing, drag]);
  const jobs = useRef({ active: false });
  const [reply, setReply] = useState(null);
  useEffect(() => {
    const queue = jobs.current;
    queue.latest = query;
    async function flush() {
      if (queue.active) return;
      queue.active = true;
      try {
        while (queue.latest?.drawing.points.length) {
          const item = queue.latest;
          let solution, error;
          try { solution = await request("solve_sketch", item); }
          catch (e) { error = e; }
          if (item.drawing === queue.latest?.drawing) setReply({ item, solution, error });
          if (queue.latest === item) break;
        }
      } finally { queue.active = false; }
    }
    const frame = requestAnimationFrame(flush);
    return () => { queue.latest = null; cancelAnimationFrame(frame); };
  }, [query, request]);
  const current = reply?.item === query;
  return { pending: drawing.points.length > 0 && !current, error: current && reply.error,
    solution: current || drag && reply?.item.drawing === drawing ? reply?.solution : null };
}
