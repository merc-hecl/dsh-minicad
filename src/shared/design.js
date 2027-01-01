import { localizedError } from "./errors.js";
import { numericRules, validDimension } from "./dimensions.js";

const geometry = new Set("part parts shape shapes mesh sketch sketches curve curves edge edges face faces surface surfaces wire".split(" "));
const directions = ["direction", "normal", "tangent", "startTangent", "endTangent", "up", "xDir"];
const defaults = { plane: "XY", axis: "Z", kFactor: 0.44, origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] };

export function fieldRules(command, field) {
  const { type, key } = field;
  const rules = {};
  if (geometry.has(type)) {
    rules.multiple = type.endsWith("s");
    rules.minItems = ["sections", "u", "v"].includes(key) || ["part.merge", "curve.makeCompatible"].includes(command) ? 2 : 1;
  }
  if (["int", "number"].includes(type)) Object.assign(rules, numericRules(command, key));
  if (type === "vector" && directions.includes(key)) rules.nonzero = true;
  if (type === "points") rules.minItems = key !== "points" ? 1 : ["sketch.profile", "sketch.polygon", "surface.cloud"].includes(command) ? 3 : ["part.locations", "part.drillLocations", "sketch.hull"].includes(command) ? 1 : 2;
  if (type === "pairs") rules.minItems = 2;
  if (Object.hasOwn(defaults, key) && field.required) rules.initial = defaults[key];
  if (command === "part.translate" && key === "by") rules.initial = [0, 0, 0];
  if (command === "part.rotate" && key === "angle") rules.initial = 0;
  if (command === "part.rib" && key === "direction") rules.initial = [0, 0, 1];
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

export function resolveObjects(model) {
  const features = new Map(model.features.map(f => [f.id, f]));
  const components = new Map(model.components.map(c => [c.id, c]));
  const parameters = new Map(model.parameters.map(p => [p.id, p]));
  const resolved = new Map();
  const fields = uid => uid && model.properties?.[uid];
  for (const item of model.objects) {
    const source = resolved.get(item.source);
    const feature = features.get(item.ref);
    const occurrence = feature?.command === "assembly.compose" && feature.outputs[item.item];
    const featureIds = new Set([item.ref, ...(source?.featureIds ?? [])]);
    const parameterIds = new Set(source?.parameterIds);
    for (const id of occurrence ? [item.ref] : featureIds) {
      const inputs = features.get(id)?.dependencies;
      for (const ref of source ? [] : inputs?.features ?? []) featureIds.add(ref);
      if (occurrence) {
        const upstream = new Set([occurrence.path[0]]);
        for (const slot of upstream) {
          const parent = feature.kinematics?.poses.find(p => p.id === slot)?.parent;
          if (parent) upstream.add(parent);
        }
        for (const link of inputs.links) {
          const entry = feature.inputs[link.field][link.path[0]];
          if (link.parameter && upstream.has(link.field === "mates" ? entry.child : entry.id)) parameterIds.add(link.parameter);
        }
        for (const mate of feature.inputs.mates ?? []) {
          if (mate.base?.face == null || !upstream.has(mate.child)) continue;
          const ref = feature.inputs.members.find(m => m.id === mate.parent).ref;
          for (const out of features.get(ref).outputs)
            for (const key of resolved.get(out.uid).parameterIds) parameterIds.add(key);
        }
      } else for (const key of inputs?.parameters ?? []) parameterIds.add(key);
    }
    for (const id of parameterIds)
      for (const key of parameters.get(id)?.dependencies ?? []) parameterIds.add(key);
    const properties = { ...fields(components.get(item.component)?.uid), ...fields(feature?.uid ?? model.baseUid),
      ...source?.properties, ...(item.ref === "base" ? item.properties : {}), ...fields(item.id) };
    if (occurrence) {
      properties.code = fields(item.id)?.code ?? source.properties.code ?? occurrence.definition;
      if (!source.properties.material && !fields(item.id)?.material) delete properties.material;
      if (fields(feature.uid)?.reference || source.properties.reference) properties.reference = true;
    }
    const name = fields(item.id)?.name ?? occurrence?.label ?? source?.name ?? properties.name ?? item.name;
    if (properties.name) properties.name = name;
    resolved.set(item.id, { ...item, name, properties, ...(source ? { sourceRef: source.ref } : {}), featureIds: [...featureIds], parameterIds: [...parameterIds],
      ...(occurrence && { path: occurrence.path, definition: occurrence.definition }),
      ...(item.ref === model.output && item.item != null && item.type === "Part" ? { partId: item.partId ?? item.id } : {}) });
  }
  return [...resolved.values()];
}

export function designObjects(state) {
  if (state?.featureModel) {
    const { objects } = state.featureModel;
    return objects.every(item => item.parameterIds && item.featureIds && item.properties) ? objects : resolveObjects(state.featureModel);
  }
  if (!state) return [];
  return (state.parts || [{ name: state.entities?.[0]?.name || "Base" }]).map((part, i) => ({
    id: "base:" + (part.id ?? i), partId: part.id, ref: "base", name: part.properties?.name ?? state.properties?.name ?? part.name, type: "Part", component: "root",
    properties: part.properties ?? state.properties ?? {}, featureIds: ["base"], parameterIds: [],
    visible: true, ...(state.parts ? { item: i } : {}),
  }));
}

export function objectRef(object) {
  return object.item == null ? "@" + object.ref : { ref: object.ref, item: object.item };
}

export function supportsTopology(object) {
  return !!object && ["Part", "Shell", "Sketch", "Face", "Wire", "Edge"].includes(object.type);
}

export function activeTopology(feature) {
  if (!feature || feature.suppressed || feature.deferred || feature.blockedBy?.length) return [];
  return feature.evolution ?? [];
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

function sceneObjects(state) {
  const objects = designObjects(state);
  const model = state?.featureModel;
  if (!model?.baseRevision || model.output === "base" ||
    !objects.some(o => o.ref === model.output && o.type === "Part")) return objects;
  return objects.map(o => o.ref === "base" && o.visible ? { ...o, visible: false } : o);
}

export function designContext(state, view) {
  const objects = sceneObjects(state);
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
  return { focused: shown.includes(view?.focused) ? view.focused : null, active, isolate, visibility, shown, selection, objects, editing: view?.editing ?? null,
    component: state?.featureModel?.components.find(c => c.id === view?.component)?.id ?? "root" };
}

export function rebuiltView(previous, next, prior) {
  const view = prior ?? {};
  const visible = new Set(sceneObjects(previous).filter(o => o.visible).map(o => o.id));
  const visibility = { ...view.visibility };
  for (const item of sceneObjects(next))
    if (!item.visible && visible.has(item.id)) delete visibility[item.id];
  const component = next.featureModel?.components.find(c => c.id === view.component)?.id;
  const sameOutput = previous?.featureModel?.output === next.featureModel?.output;
  return { visibility, component,
    ...(sameOutput ? { active: view.active, focused: view.focused, isolate: view.isolate } : {}) };
}

export function commandContext(spec, context, features, editing) {
  const position = features.findIndex(f => f.id === editing);
  const allowed = new Set((position < 0 ? features : features.slice(0, position)).map(f => f.id));
  const objects = context.objects.filter(o => o.ref === "base" || allowed.has(o.ref));
  const picks = context.selection.filter(item => objects.some(obj => obj.id === item.object));
  const chosen = [...new Set(picks.map(p => p.object))];
  const active = objects.find(o => o.id === (chosen[0] ?? context.active));
  const inputs = {}, missing = [], fields = {}, used = new Set(), usedPicks = new Set();
  let score = 0;
  for (const field of spec.fields) {
    const { type, key, required, multiple } = field;
    if (type === "members") {
      if (!features.some(f => allowed.has(f.id) && (f.output === "Part" || f.command === "assembly.compose" && f.output)))
        missing.push(key);
      continue;
    }
    if (field.initial !== undefined) inputs[key] = field.initial;
    if (!geometry.has(type)) {
      if (active && accepts(field, active.type) && required) { inputs[key] = objectRef(active); score++; }
      continue;
    }
    const matches = objects.filter(obj => accepts(field, obj.type));
    const sub = ["edge", "edges", "face", "faces"].includes(type);
    const picked = picks.filter(item => {
      if (usedPicks.has(item)) return false;
      const source = objects.find(o => o.id === item.object);
      return supportsTopology(source) && accepts(field, item.kind === "edges" ? "Edge" : "Face");
    });
    const direct = sub || /^(surface|curve)/.test(type) ? picked : [];
    const selected = chosen.map(id => matches.find(obj => obj.id === id)).filter(Boolean);
    const choices = [...new Set([...selected, active].filter(obj => matches.includes(obj)))].filter(obj => !used.has(obj.id));
    fields[key] = matches.map(obj => obj.id);
    if (direct.length) {
      const take = multiple ? direct : direct.slice(0, 1);
      inputs[key] = multiple ? take.map(selectionRef) : selectionRef(take[0]);
      for (const item of take) {
        usedPicks.add(item);
        used.add(item.object);
      }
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
      if (!validDimension(field, value))
        issues.push({ key, reason: "range", type, min, max, exclusiveMin, nonzero });
    }
    if (Array.isArray(value) && (value.length < minItems && (!geometry.has(type) || !value.some(v => v?.selector || typeof v === "string")) ||
        type === "vector" && ![2, 3].includes(value.length) || nonzero && value.every(n => n === 0)))
      issues.push({ key, reason: "range", type, minItems });
  }
  if (spec.id === "assembly.compose" && Array.isArray(inputs.members) && !inputs.members.length)
    issues.push({ key: "members", reason: "range", minItems: 1 });
  if (inputs.outerRadius <= inputs.innerRadius) issues.push({ key: "outerRadius", reason: "order" });
  if (spec.id === "sketch.roundedRectangle" && inputs.radius * 2 > Math.min(inputs.width, inputs.height))
    issues.push({ key: "radius", reason: "range", max: Math.min(inputs.width, inputs.height) / 2 });
  if (["part.loft", "surface.loftedCurves"].includes(spec.id)) {
    if (inputs.closed && Array.isArray(inputs.sections) && inputs.sections.length < 3)
      issues.push({ key: "sections", reason: "range", minItems: 3 });
    if (inputs.ruled || inputs.closed) for (const key of ["startTangent", "endTangent"])
      if (inputs[key] != null) issues.push({ key, reason: "incompatible", other: inputs.ruled ? "ruled" : "closed" });
  }
  if (["part.sweep", "surface.sweptCurve"].includes(spec.id) && inputs.translational && inputs.up != null)
    issues.push({ key: "up", reason: "incompatible", other: "translational" });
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
  return { active, focused, isolate, visibility, selection, editing, component };
}
