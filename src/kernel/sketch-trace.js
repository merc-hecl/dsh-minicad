import * as cad from "@classcad/smlibwasm";
import { arcGeometry } from "../shared/sketch.js";
import { effectiveInputs, equalGroup } from "../shared/feature-dimensions.js";
import { replayMatches } from "./topology.js";

function describes(edge, curve, points) {
  const near = (v, p) => Math.hypot(v.x - p.x, v.y - p.y) < 1e-6;
  if (curve.kind === "circle")
    return edge.geomType === "circle" && near(edge.arcCenter, points.get(curve.center)) && Math.abs(edge.radius - curve.radius) < 1e-6;
  const a = points.get(curve.start), b = points.get(curve.end);
  if (!(near(edge.start, a) && near(edge.end, b) || near(edge.start, b) && near(edge.end, a))) return false;
  if (curve.kind === "line") return edge.geomType === "line";
  if (edge.geomType !== "circle") return false;
  const { center, radius, startAngle, sweep } = arcGeometry(curve, points);
  const angle = startAngle + sweep / 2;
  return near(edge.pointAt(0.5), { x: center.x + radius * Math.cos(angle), y: center.y + radius * Math.sin(angle) });
}

function curveConstraints(drawing, curve) {
  const points = new Set([curve.start, curve.end, curve.center].filter(Boolean));
  const curves = new Set([curve.id]);
  for (const [ids, kind] of [[curves, "equal"], [points, "coincident"]]) {
    for (const id of ids) for (const rule of drawing.constraints)
      if (rule.kind === kind && rule.refs.includes(id)) for (const ref of rule.refs) ids.add(ref);
  }
  return drawing.constraints.filter(rule => rule.refs.some(ref => points.has(ref) || ref === curve.id ||
    curves.has(ref) && ["radius", "diameter", "distance", "equal"].includes(rule.kind)));
}

export function traceSketch(feature, objects, item, placement) {
  const profile = objects.get(placement?.id ?? feature.id);
  const boundary = item instanceof cad.Face ? item.edges() : new cad.ShapeList(item);
  const candidates = profile.edges();
  let edges = candidates.filter(edge => boundary.derivedFrom(edge).length);
  if (!edges.length) edges = candidates.filter(edge => replayMatches(edge, boundary).length === 1);
  if (edges.length !== 1) return;
  const { points, curves } = feature.solution;
  const byId = new Map(points.map(p => [p.id, p]));
  const edge = placement ? objects.trace.get(placement.id).args.plane.location.inverse().mul(edges[0]) : edges[0];
  const matches = curves.filter(curve => !curve.construction && describes(edge, curve, byId));
  if (matches.length !== 1) return;
  const curve = matches[0];
  const drawing = feature.inputs.drawing;
  const fields = curveConstraints(drawing, curve).filter(c => c.value !== undefined).map(c => c.id);
  const constraints = curveConstraints(effectiveInputs(feature).drawing, curve);
  const group = fields.map(key => equalGroup(drawing, key)).find(g => g?.curves.includes(curve.id));
  return { featureId: feature.id, curve, constraints, fields,
    ...(group && { group: { field: group.rule.id, curves: group.curves } }) };
}
