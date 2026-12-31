import * as cad from "@classcad/smlibwasm";
import { localizedError } from "../shared/errors.js";
import { arcGeometry } from "../shared/sketch.js";

const xy = p => [p.x, p.y];
const degrees = r => r * 180 / Math.PI;
const same = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-7;

function edge(curve, points) {
  if (curve.kind === "line") return cad.Line(xy(points.get(curve.start)), xy(points.get(curve.end)));
  const { center, startAngle, sweep, radius } = arcGeometry(curve, points);
  return cad.CenterArc(xy(center), radius, degrees(startAngle), degrees(sweep));
}

function chains(curves, points) {
  const nodes = [], incident = new Map();
  function node(id) {
    const point = points.get(id);
    const index = nodes.findIndex(p => same(point, p));
    if (index !== -1) return index;
    incident.set(nodes.length, []);
    return nodes.push(point) - 1;
  }
  const todo = new Set();
  for (const curve of curves) {
    const segment = { curve, a: node(curve.start), b: node(curve.end) };
    for (const key of [segment.a, segment.b]) {
      const list = incident.get(key);
      list.push(segment);
      if (list.length > 2) throw localizedError("轮廓存在分支", "Branched profile", ": " + curve.id);
    }
    todo.add(segment);
  }
  const wires = [];
  while (todo.size) {
    const first = todo.values().next().value;
    const group = new Set([first]);
    for (const item of group) for (const key of [item.a, item.b])
      for (const other of incident.get(key)) group.add(other);
    for (const item of group) todo.delete(item);
    const wire = new cad.Wire([...group].map(s => edge(s.curve, points)), { sort: true });
    wires.push({ wire, id: first.curve.id });
  }
  return wires;
}

export function sketchProfile(solution, wireOnly) {
  const points = new Map(solution.points.map(p => [p.id, p]));
  const curves = solution.curves.filter(c => !c.construction);
  if (!curves.length) throw localizedError("缺少轮廓", "Missing profile");
  const circles = curves.filter(c => c.kind === "circle")
    .map(c => cad.Circle(c.radius).translate(...xy(points.get(c.center)), 0));
  const wires = chains(curves.filter(c => c.kind !== "circle"), points);
  if (wireOnly) {
    if (circles.length + wires.length !== 1) throw localizedError("请选择一条连续路径", "Expected a single continuous path");
    return wires[0]?.wire ?? circles[0].wires()[0];
  }
  const profiles = wires.map(({ wire, id }) => {
    if (!wire.isClosed) throw localizedError("轮廓未闭合", "Open profile", ": " + id);
    return cad.makeFace(wire);
  }).concat(circles);
  const result = profiles.length === 1 ? profiles[0] : cad.xor(...profiles);
  if (!(result.area > 0) || !Number.isFinite(result.area)) throw localizedError("轮廓无效", "Invalid profile");
  return result;
}
