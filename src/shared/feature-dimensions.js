import { constrained } from "./sketch.js";

export const layouts = new Map(["grid", "polar", "hex", "locations"].flatMap(name => [
  ["part." + name, name], ["part.drill" + name[0].toUpperCase() + name.slice(1), name],
]));
export const isDrill = command => command.startsWith("part.drill");
export const isPattern = command => layouts.has(command) && !isDrill(command);
export const drillFields = ["diameter", "depth", "boreDiameter", "boreDepth", "sinkDiameter", "angle", "x", "y"];
export const refId = value => typeof value === "string" && value.startsWith("@") ? value.slice(1) : value?.ref;

const placements = new Set(["part.translate", "part.rotate", "part.mirror"]);

export function seedSteps(pattern, features) {
  const steps = [];
  let body = pattern.inputs.body;
  while (body && body.item == null && !body.object && !body.kind) {
    const step = features.get(refId(body));
    if (!step) break;
    steps.push(step);
    if (!placements.has(step.command)) return steps.reverse();
    body = step.inputs.body;
  }
  return [];
}

export function dimensionSource(feature, features) {
  return isPattern(feature.command) ? seedSteps(feature, features)[0] : feature;
}

export function effectiveDimensions(feature, instance) {
  const result = Object.create(null);
  for (const d of feature.overrides ?? []) if (!d.instance) result[d.field] = d.value;
  if (instance) for (const d of feature.overrides ?? []) if (d.instance === instance) result[d.field] = d.value;
  return result;
}

export function equalGroup(drawing, field) {
  const rule = drawing.constraints.find(c => c.id === field);
  if (!rule || rule.refs.length !== 1 || !["radius", "diameter", "distance"].includes(rule.kind)) return;
  const curves = new Set(rule.refs), links = new Set();
  for (const curve of curves) for (const c of drawing.constraints) {
    if (c.kind !== "equal" || !c.refs.includes(curve)) continue;
    links.add(c.id);
    for (const ref of c.refs) curves.add(ref);
  }
  if (!links.size || links.size !== curves.size - 1) return;
  if (drawing.constraints.some(c => c !== rule && c.value !== undefined && c.refs.some(id => curves.has(id)))) return;
  return { rule, curves: [...curves], links: [...links] };
}

function localConstraints(feature, patch) {
  const drawing = feature.inputs.drawing;
  const rules = new Map(drawing.constraints.map(rule => [rule.id, Object.hasOwn(patch, rule.id) ?
    { ...rule, value: patch[rule.id] } : rule]));
  const local = feature.overrides.filter(d => d.instance);
  for (const [field, changes] of Map.groupBy(local, d => d.field)) {
    const { curves, links } = equalGroup(drawing, field);
    const values = new Map(changes.map(d => [d.instance, d.value]));
    const size = rules.get(field);
    // If the driving curve becomes independent, move the common dimension to a remaining member.
    const anchor = curves.find(id => !values.has(id)) ?? curves[0];
    const ids = [field, ...links];
    for (const [i, curve] of [anchor, ...curves.filter(id => id !== anchor)].entries()) {
      const id = ids[i];
      rules.set(id, curve === anchor || values.has(curve)
        ? { id, kind: size.kind, refs: [curve], value: values.get(curve) ?? size.value }
        : { id, kind: "equal", refs: [anchor, curve] });
    }
  }
  return [...rules.values()];
}

export function effectiveInputs(feature) {
  if (!feature.overrides?.length || layouts.has(feature.command)) return feature.inputs;
  const patch = effectiveDimensions(feature);
  if (!constrained(feature.command)) return { ...feature.inputs, ...patch };
  const drawing = feature.inputs.drawing;
  const constraints = localConstraints(feature, patch);
  return { ...feature.inputs, drawing: { ...drawing, constraints } };
}

export function sketchEdits(feature, drawing) {
  const operations = [];
  if (!feature?.overrides?.length) return { drawing, operations };
  const original = feature.inputs.drawing;
  const before = new Map(effectiveInputs(feature).drawing.constraints.map(c => [c.id, c]));
  const next = new Map(drawing.constraints.map(c => [c.id, c]));
  const base = new Map(original.constraints.map(c => [c.id, c]));
  for (const [field, overrides] of Map.groupBy(feature.overrides, d => d.field)) {
    const group = equalGroup(original, field);
    const ids = [field, ...(group?.links ?? [])];
    const sameRelations = ids.every(id => next.get(id)?.kind === before.get(id).kind &&
      JSON.stringify(next.get(id).refs) === JSON.stringify(before.get(id).refs));
    if (!sameRelations) {
      for (const d of overrides) operations.push({ ...d, op: "set_dimension", id: feature.id, value: null });
      continue;
    }
    for (const id of ids) {
      const rule = next.get(id);
      next.set(id, base.get(id));
      if (JSON.stringify(rule.value) === JSON.stringify(before.get(id).value)) continue;
      const target = overrides.find(d => d.instance && d.instance === rule.refs[0]) ?? overrides.find(d => !d.instance);
      if (target) operations.push({ ...target, op: "set_dimension", id: feature.id, value: rule.value });
      else next.set(field, { ...base.get(field), value: rule.value });
    }
  }
  return { drawing: { ...drawing, constraints: [...next.values()] }, operations };
}
