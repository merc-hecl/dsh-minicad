import { localizedError } from "./errors.js";

import { updateReview } from "./proposal.js";

const geometry = new Set("part parts shape shapes mesh sketch sketches curve curves edge edges face faces surface surfaces wire".split(" "));
const positives = new Set("length width radius majorRadius minorRadius outerRadius depth sinkRadius boreRadius boreDepth rx ry size tolerance step length2".split(" "));
const positiveCounts = new Set(["count", "xCount", "yCount", "stripes"]);
const directions = ["direction", "normal", "tangent", "endTangent", "xDir"];
const ranges = {
  sides: { min: 3 }, index: { min: 0 }, kFactor: { min: 0, max: 1 }, fraction: { exclusiveMin: 0, max: 1 },
  topRadius: { min: 0 }, bottomRadius: { min: 0 }, innerRadius: { min: 0 },
};
const defaults = { plane: "XY", axis: "Z", kFactor: 0.44, origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] };

export function fieldRules(command, field) {
  const { type, key } = field;
  const rules = {};
  if (geometry.has(type)) {
    rules.multiple = type.endsWith("s");
    rules.minItems = ["sections", "u", "v"].includes(key) || ["part.merge", "curve.makeCompatible"].includes(command) ? 2 : 1;
  }
  if (["int", "number"].includes(type)) {
    if (positiveCounts.has(key)) rules.min = command === "deform.lattice" ? 2 : 1;
    if (positives.has(key) && !["curve.radiusArc", "deform.bend"].includes(command)) rules.exclusiveMin = 0;
    if (Object.hasOwn(ranges, key)) Object.assign(rules, ranges[key]);
    if (key === "height" && command.startsWith("part.") && !/extrude|tapered/.test(command)) rules.exclusiveMin = 0;
    if (["height", "thickness", "factor"].includes(key)) rules.nonzero = true;
  }
  if (type === "vector" && directions.includes(key)) rules.nonzero = true;
  if (type === "points") rules.minItems = key !== "points" ? 1 : ["sketch.profile", "sketch.polygon", "surface.cloud"].includes(command) ? 3 : ["part.locations", "sketch.hull"].includes(command) ? 1 : 2;
  if (type === "pairs") rules.minItems = 2;
  if (Object.hasOwn(defaults, key) && field.required) rules.initial = defaults[key];
  if (command === "part.translate" && key === "by") rules.initial = [0, 0, 0];
  if (command === "part.rotate" && key === "angle") rules.initial = 0;
  return rules;
}

export function accepts(field, type) {
  const kind = field.type;
  if (type === "Mesh") return kind === "mesh" || !!field.acceptsMesh;
  if (type === "Point") return kind === "vector";
  if (type === "Frame") return ["plane", "axis", "vector"].includes(kind);
  if (type === "Plane" || type === "Axis") return kind === type.toLowerCase();
  if (!geometry.has(kind)) return false;
  return kind.startsWith("shape") || kind.startsWith(type.toLowerCase()) ||
    kind.startsWith("surface") && ["Shell", "Face"].includes(type) ||
    kind.startsWith("curve") && ["Edge", "Wire"].includes(type);
}

export function designObjects(state) {
  if (state?.featureModel) return state.featureModel.objects;
  if (!state) return [];
  return (state.parts || [{ name: state.entities?.[0]?.name || "Base" }]).map((part, i) => ({
    id: "base:" + i, ref: "base", name: part.name, type: "Part", component: "root",
    visible: true, ...(state.parts ? { item: i } : {}),
  }));
}

export function objectRef(object) {
  return object.item == null ? "@" + object.ref : { ref: object.ref, item: object.item };
}

export function supportsTopology(object) {
  return !!object && ["Part", "Shell", "Sketch", "Face", "Wire", "Edge"].includes(object.type);
}

export function selectionRef({ ref, item, kind, index }) {
  return { ref, ...(item == null ? {} : { item }), kind, index };
}

export function dependenciesOf(model, id) {
  const features = model?.features ?? [];
  const before = new Set(), after = new Set();
  for (let i = features.length - 1; i >= 0; i--) {
    const item = features[i];
    if (item.id === id || before.has(item.id)) for (const parent of item.dependencies.features) before.add(parent);
  }
  for (const item of features)
    if (item.dependencies.features.some(parent => parent === id || after.has(parent))) after.add(item.id);
  return { upstream: [...before], downstream: [...after] };
}

export function designContext(state, view) {
  const objects = designObjects(state);
  const output = state?.featureModel?.output ?? "base";
  const ids = new Set(objects.map(obj => obj.id));
  const valid = id => ids.has(id);
  const active = valid(view?.active) ? view.active : objects.find(obj => obj.ref === output)?.id ?? null;
  const isolate = valid(view?.isolate) ? view.isolate : null;
  const visibility = Object.fromEntries(Object.entries(view?.visibility ?? {}).filter(([id]) => valid(id)));
  const shown = objects.filter(obj => isolate ? obj.id === isolate : visibility[obj.id] ?? obj.visible).map(obj => obj.id);
  const selection = (view?.selection ?? []).filter(item => shown.includes(item.object)).map(item => {
    const object = objects.find(obj => obj.id === item.object);
    return { ...item, ref: object.ref, item: object.item };
  });
  return { focused: shown.includes(view?.focused) ? view.focused : null, locks: view?.locks ?? {}, proposal: view?.proposal ?? null, active, isolate, visibility, shown, selection, objects, editing: view?.editing ?? null,
    component: state?.featureModel?.components.find(c => c.id === view?.component)?.id ?? "root" };
}

export function rebuiltView(previous, next, prior) {
  const view = prior ?? {};
  const visible = new Set(designObjects(previous).filter(o => o.visible).map(o => o.id));
  const visibility = { ...view.visibility };
  for (const item of designObjects(next))
    if (!item.visible && visible.has(item.id)) delete visibility[item.id];
  const component = next.featureModel?.components.find(c => c.id === view.component)?.id;
  const sameOutput = previous?.featureModel?.output === next.featureModel?.output;
  return { locks: view.locks, visibility, component,
    ...(sameOutput ? { active: view.active, focused: view.focused, isolate: view.isolate } : {}) };
}

export function commandContext(spec, context, features, editing) {
  const position = features.findIndex(f => f.id === editing);
  const allowed = new Set((position < 0 ? features : features.slice(0, position)).map(f => f.id));
  const objects = context.objects.filter(o => o.ref === "base" || allowed.has(o.ref));
  const picks = context.selection.filter(item => objects.some(obj => obj.id === item.object));
  const chosen = [...new Set(picks.map(p => p.object))];
  const active = objects.find(o => o.id === (chosen[0] ?? context.active));
  const inputs = {}, missing = [], fields = {}, used = new Set();
  let score = 0;
  for (const field of spec.fields) {
    const { type, key, required, multiple } = field;
    if (field.initial !== undefined) inputs[key] = field.initial;
    if (!geometry.has(type)) {
      if (active && accepts(field, active.type) && required) { inputs[key] = objectRef(active); score++; }
      continue;
    }
    const matches = objects.filter(obj => accepts(field, obj.type));
    const sub = ["edge", "edges", "face", "faces"].includes(type);
    const picked = picks.filter(item => {
      const source = objects.find(o => o.id === item.object);
      return supportsTopology(source) && accepts(field, item.kind === "edges" ? "Edge" : "Face");
    });
    const direct = sub || /^(surface|curve)/.test(type) ? picked : [];
    const selected = chosen.map(id => matches.find(obj => obj.id === id)).filter(Boolean);
    const choices = [...new Set([...selected, active].filter(obj => matches.includes(obj)))].filter(obj => !used.has(obj.id));
    fields[key] = matches.map(obj => obj.id);
    if (direct.length) {
      inputs[key] = multiple ? direct.map(selectionRef) : selectionRef(direct[0]);
      score += 5;
    } else if (required && choices.length) {
      const take = multiple ? choices : choices.slice(0, 1);
      if (take.length >= field.minItems) {
        inputs[key] = multiple ? take.map(objectRef) : objectRef(take[0]);
        take.forEach(obj => used.add(obj.id));
        score += selected.length ? 3 : 1;
      }
    }
    const topology = /^(face|surface)/.test(type) ? "faces" : "edges";
    const mayPick = (sub || /^(surface|curve)/.test(type)) && objects.some(obj => supportsTopology(obj) &&
      (obj.counts?.[topology] ?? 1) > 0);
    if (required && !mayPick && (matches.length < field.minItems || key === "tool" && matches.length < 2)) missing.push(key);
  }
  return { id: spec.id, available: !missing.length, missing: [...new Set(missing)], inputs, fields, score };
}

export function issuesFor(spec, inputs) {
  const issues = [];
  for (const field of spec.fields) {
    const { key, required, type, min, max, exclusiveMin, nonzero, minItems } = field;
    const value = inputs[key];
    if (value == null || value === "") {
      if (required) issues.push({ key, reason: "required", type });
      continue;
    }
    if (type === "number" || type === "int") {
      if (!Number.isFinite(value) || type === "int" && !Number.isInteger(value) ||
          value < min || value > max || value <= exclusiveMin || nonzero && value === 0)
        issues.push({ key, reason: "range", type, min, max, exclusiveMin, nonzero });
    }
    if (Array.isArray(value) && (value.length < minItems && (!geometry.has(type) || !value.some(v => v?.selector || typeof v === "string")) ||
        type === "vector" && ![2, 3].includes(value.length) || nonzero && value.every(n => n === 0)))
      issues.push({ key, reason: "range", type, minItems });
  }
  if (inputs.outerRadius <= inputs.innerRadius) issues.push({ key: "outerRadius", reason: "order" });
  if (spec.id === "part.counterbore" && inputs.boreDepth > inputs.depth) issues.push({ key: "boreDepth", reason: "order" });
  if (spec.id === "files.meshBoolean" && inputs.body && JSON.stringify(inputs.body) === JSON.stringify(inputs.tool))
    issues.push({ key: "tool", reason: "distinct" });
  return issues;
}

export function updateView(state, prior, patch) {
  const view = designContext(state, prior);
  const known = id => view.objects.some(obj => obj.id === id && !obj.selection);
  const fail = () => { throw localizedError("设计上下文已失效", "Invalid design context"); };
  for (const key of ["active", "isolate"]) if (Object.hasOwn(patch, key)) {
    if (patch[key] !== null && !known(patch[key])) fail();
    view[key] = patch[key];
  }
  if (patch.visibility) for (const [id, visible] of Object.entries(patch.visibility)) {
    if (!known(id) || typeof visible !== "boolean") fail();
    view.visibility[id] = visible;
  }
  if (patch.component) {
    if (patch.component !== "root" && !state.featureModel?.components.some(c => c.id === patch.component)) fail();
    view.component = patch.component;
  }
  if (Object.hasOwn(patch, "editing")) {
    if (patch.editing && !state.featureModel?.features.some(f => f.id === patch.editing)) fail();
    view.editing = patch.editing;
  }
  if (patch.selection || Object.hasOwn(patch, "active")) view.focused = null;
  if (patch.focused) {
    if (!known(patch.focused)) fail();
    view.active = view.focused = patch.focused;
    view.selection = [];
  }
  if (patch.selection) {
    view.selection = patch.selection.map(({ object, kind, index, point }) => {
      const obj = view.objects.find(item => item.id === object);
      if (!obj || obj.selection || !["faces", "edges"].includes(kind) || !Number.isInteger(index) || index < 0 ||
          index >= obj.counts?.[kind] || point != null && (!Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite))) fail();
      return { object, kind, index, point };
    });
  }
  const { active, focused, isolate, visibility, selection, editing, component } = designContext(state, view);
  return { active, focused, isolate, visibility, selection, editing, component, ...updateReview(state?.featureModel, view, patch) };
}
