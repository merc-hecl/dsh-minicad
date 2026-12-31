import { GcsWrapper, init_planegcs_module, SolveStatus } from "@salusoft89/planegcs";
import { validate } from "../shared/cad-schema.js";
import { localizedError } from "../shared/errors.js";
import { arcGeometry, dimensions, dragSchema, drawingSchema, orderedRefs } from "../shared/sketch.js";

const engine = await init_planegcs_module({ print: message => console.error(message) });
const coordinate = (o_id, prop) => ({ o_id, prop });
const line = (id, start, end) => ({ id, type: "line", p1_id: start, p2_id: end });
const unique = array => [...new Set(array)];
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const tolerance = 1e-7;

function invalid(id) {
  throw Object.assign(localizedError("草图定义无效", "Invalid sketch definition", ": " + id),
    { code: "INVALID_SKETCH", details: { id } });
}

function relation(rule, entities, auxiliary) {
  const { id, kind, value } = rule;
  const refs = orderedRefs(kind, rule.refs, entities);
  if (!refs || dimensions.has(kind) !== (value !== undefined)) invalid(id);
  if (dimensions.has(kind) && !Number.isFinite(value)) invalid(id);
  if (["radius", "diameter", "distance"].includes(kind) && value <= 0) invalid(id);
  const [a, b, axis] = refs;
  const first = entities.get(a), second = entities.get(b);
  const pair = { p1_id: a, p2_id: b };
  const lines = { l1_id: a, l2_id: b };
  const suffix = (first.kind?.[0] ?? "p") + (second?.kind?.[0] ?? "p");
  switch (kind) {
    case "coincident": return { type: "p2p_coincident", ...pair };
    case "onLine": return { type: "point_on_line_pl", p_id: a, l_id: b };
    case "vertical":
    case "horizontal": return b ? { type: kind + "_pp", ...pair } : { type: kind + "_l", l_id: a };
    case "parallel": return { type: "parallel", ...lines };
    case "perpendicular": return { type: "perpendicular_ll", ...lines };
    case "symmetric": return { type: "p2p_symmetric_ppl", ...pair, l_id: axis };
    case "distance": return { type: "p2p_distance", distance: value,
      p1_id: first.start ?? a, p2_id: first.end ?? b };
    case "dx":
    case "dy": return { type: "difference", param1: coordinate(a, kind[1]), param2: coordinate(b, kind[1]), difference: value };
    case "x":
    case "y": return { type: "equal", param1: coordinate(a, kind), param2: value };
    case "radius":
    case "diameter": return { type: "equal", param1: coordinate(a, "radius"), param2: kind === "diameter" ? value / 2 : value };
    case "equal":
      if (suffix === "ll") return { type: "equal_length", ...lines };
      return { type: "equal", param1: coordinate(a, "radius"), param2: coordinate(b, "radius") };
    case "tangent": {
      const common = [first.start, first.end].find(p => p && (p === second.start || p === second.end));
      if (common) {
        // At a shared endpoint the distance-to-line equation has a singular derivative.
        const radius = curve => {
          const helper = line(":" + auxiliary.length, curve.center, common);
          auxiliary.push(helper);
          return helper.id;
        };
        return first.kind === "line" ? { type: "perpendicular_ll", l1_id: a, l2_id: radius(second) }
          : { type: "parallel", l1_id: radius(first), l2_id: radius(second) };
      }
      const same = suffix[0] === suffix[1];
      return { type: "tangent_" + suffix, [suffix[0] + (same ? "1_id" : "_id")]: a,
        [suffix[1] + (same ? "2_id" : "_id")]: b };
    }
  }
  invalid(id);
}

function primitives(drawing, drag) {
  const entities = new Map();
  const ids = new Set();
  for (const item of [...drawing.points, ...drawing.curves, ...drawing.constraints]) {
    if (!item.id.trim() || item.id.startsWith(":") || ids.has(item.id)) invalid(item.id);
    ids.add(item.id);
  }
  const geometry = [], rules = [], internal = new Map();
  function addRule(owner, rule) {
    const id = ":rule" + rules.length;
    internal.set(id, owner);
    rules.push({ id, ...rule });
  }
  for (const p of drawing.points) {
    entities.set(p.id, p);
    geometry.push({ id: p.id, type: "point", x: p.x, y: p.y, fixed: false });
    if (p.fixed) for (const axis of ["x", "y"])
      addRule(p.id, { type: "equal", param1: coordinate(p.id, axis), param2: p[axis] });
  }
  if (drag && !entities.has(drag.point)) invalid(drag.point);
  for (const curve of drawing.curves) {
    const { id, kind, center, start, end } = curve;
    const refs = kind === "line" ? [start, end] : kind === "circle" ? [center] : [start, end, center];
    if (new Set(refs).size !== refs.length || refs.some(p => !entities.has(p) || entities.get(p).kind)) invalid(id);
    entities.set(id, curve);
    if (kind === "line") geometry.push(line(id, start, end));
    if (kind === "circle") geometry.push({ id, type: "circle", c_id: center, radius: curve.radius });
    if (kind !== "arc") continue;
    const { radius, startAngle, sweep } = arcGeometry(curve, entities);
    if (radius <= tolerance || !sweep) invalid(id);
    geometry.push({ id, type: "arc", c_id: center, start_id: start, end_id: end, radius,
      start_angle: startAngle, end_angle: startAngle + sweep });
    addRule(id, { type: "arc_rules", a_id: id });
  }
  const auxiliary = [];
  for (const rule of drawing.constraints) rules.push({ id: rule.id, ...relation(rule, entities, auxiliary) });
  if (drag && !entities.get(drag.point).fixed) {
    geometry.push({ id: ":cursor", type: "point", x: drag.x, y: drag.y, fixed: true });
    addRule(drag.point, { type: "p2p_coincident", p1_id: drag.point, p2_id: ":cursor", temporary: true });
  }
  return { list: [...geometry, ...auxiliary, ...rules], internal };
}

export function solveSketch(drawing, drag) {
  validate(drawing, drawingSchema, "drawing");
  if (drag !== undefined) validate(drag, dragSchema, "drag");
  const { list, internal } = primitives(drawing, drag);
  const wrapper = new GcsWrapper(new engine.GcsSystem(), engine);
  try {
    wrapper.push_primitives_and_params(list);
    const code = wrapper.solve();
    const dof = wrapper.gcs.dof();
    const publicIds = ids => unique(ids.map(id => internal.get(id) ?? id));
    const conflicts = publicIds(wrapper.get_gcs_conflicting_constraints());
    const redundant = publicIds([...wrapper.get_gcs_redundant_constraints(), ...wrapper.get_gcs_partially_redundant_constraints()]);
    const diagnostics = { dof, conflicts, redundant };
    if (conflicts.length || dof < 0) return { ...diagnostics, status: "conflict" };
    if (code !== SolveStatus.Success && code !== SolveStatus.Converged) return { ...diagnostics, status: "failed" };
    wrapper.apply_solution();
    const solved = new Map(wrapper.sketch_index.get_primitives().map(item => [item.id, item]));
    const points = drawing.points.map(p => {
      const { x, y } = solved.get(p.id);
      return p.fixed ? p : { ...p, x, y };
    });
    const curves = drawing.curves.map(c => c.kind === "circle" ? { ...c, radius: solved.get(c.id).radius } : c);
    const bad = points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y)) ||
      curves.some(c => c.kind === "circle" ? !(solved.get(c.id).radius > tolerance) :
        distance(solved.get(c.start), solved.get(c.end)) < tolerance || c.kind === "arc" &&
        Math.abs(distance(solved.get(c.start), solved.get(c.center)) - distance(solved.get(c.end), solved.get(c.center))) > tolerance);
    if (bad) return { ...diagnostics, status: "degenerate" };
    return { ...diagnostics, status: dof ? "underconstrained" : "fully_constrained", points, curves };
  } finally {
    wrapper.destroy_gcs_module();
  }
}

export function requireSolution(solution) {
  if (solution.points) return;
  const conflict = solution.status === "conflict";
  throw Object.assign(localizedError(conflict ? "草图约束冲突" : "草图求解失败", conflict ? "Conflicting sketch constraints" : "Sketch solve failed",
    solution.conflicts.length ? ": " + solution.conflicts.join(", ") : ""),
    { code: conflict ? "SKETCH_CONFLICT" : "SKETCH_UNSOLVED", details: { sketch: solution } });
}
