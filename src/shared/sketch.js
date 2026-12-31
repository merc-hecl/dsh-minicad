import { object, text } from "./cad-schema.js";

const numeric = { type: "number" }, flag = { type: "boolean" };
const point = object({ id: text, x: numeric, y: numeric, fixed: flag }, ["id", "x", "y"]);
const curve = (kind, fields) => object({ id: text, kind: { const: kind }, construction: flag, ...fields,
  ...(kind === "arc" && { clockwise: flag }) }, ["id", "kind", ...Object.keys(fields)]);
const ends = { start: text, end: text };

export const relations = {
  coincident: ["pp"], horizontal: ["l", "pp"], vertical: ["l", "pp"],
  parallel: ["ll"], perpendicular: ["ll"], onLine: ["pl"],
  tangent: ["lc", "la", "cc", "ca", "aa"], symmetric: ["ppl"],
  equal: ["ll", "cc", "ca", "aa"],
  distance: ["pp", "l"], dx: ["pp"], dy: ["pp"], x: ["p"], y: ["p"],
  radius: ["a", "c"], diameter: ["a", "c"],
};
export const dimensions = new Set(["distance", "dx", "dy", "x", "y", "radius", "diameter"]);
export const constrained = command => command === "sketch.constrained" || command === "curve.constrained";

export function orderedRefs(kind, refs, entities) {
  if (!Object.hasOwn(relations, kind) || new Set(refs).size !== refs.length) return;
  const keys = refs.map(id => {
    const entity = entities.get(id);
    return entity ? entity.kind?.[0] ?? "p" : "?";
  });
  for (const signature of relations[kind]) {
    if (signature.length !== keys.length) continue;
    const remaining = keys.slice();
    const ordered = [];
    for (const letter of signature) {
      const i = remaining.indexOf(letter);
      if (i < 0) break;
      ordered.push(refs[i]);
      remaining[i] = null;
    }
    if (ordered.length === keys.length) return ordered;
  }
}

export const drawingSchema = object({
  points: { type: "array", items: point, minItems: 1, maxItems: 512 },
  curves: { type: "array", maxItems: 512, items: { anyOf: [
    curve("line", ends), curve("circle", { center: text, radius: { type: "number", exclusiveMinimum: 0 } }),
    curve("arc", { ...ends, center: text }),
  ] } },
  constraints: { type: "array", maxItems: 1024, items: object({
    id: text, kind: { type: "string", enum: Object.keys(relations) },
    refs: { type: "array", items: text, minItems: 1, maxItems: 3 },
    value: { anyOf: [numeric, object({ parameter: text })] },
  }, ["id", "kind", "refs"]) },
});
export const dragSchema = object({ point: text, x: numeric, y: numeric });

export function sketchSolveInput(drawing, drag) {
  return drag == null ? { drawing } : { drawing, drag };
}

export const sketchContract = {
  schema: drawingSchema,
  relations,
  dimensions: [...dimensions],
  description: "XY, mm. Unique IDs across points, curves and constraints. Use shared point IDs for joined ends. Arc runs counterclockwise unless clockwise. Construction curves are excluded. Relation signatures use p=point, l=line, c=circle, a=arc. Dimension value is numeric or {parameter:id}. dx/dy are signed second minus first. x/y are absolute. Closed loops use even-odd fill. curve.constrained accepts one continuous wire.",
};

export function arcGeometry(curve, points) {
  const center = points.get(curve.center), start = points.get(curve.start), end = points.get(curve.end);
  const angle = p => Math.atan2(p.y - center.y, p.x - center.x);
  const startAngle = angle(start);
  let sweep = angle(end) - startAngle;
  if (curve.clockwise && sweep > 0) sweep -= 2 * Math.PI;
  if (!curve.clockwise && sweep < 0) sweep += 2 * Math.PI;
  return { center, startAngle, sweep, radius: Math.hypot(start.x - center.x, start.y - center.y) };
}

export function solvedDrawing(drawing, solution) {
  return { ...drawing, points: solution.points, curves: solution.curves };
}
