import { accepts } from "../shared/design.js";
import { localizedError } from "../shared/errors.js";
import { dimensionSource, effectiveInputs, isDrill } from "../shared/feature-dimensions.js";
import { traceDimensions } from "./feature-dimensions.js";
import { designGraph } from "./engineering.js";
import { lookup } from "./commands.js";
import { topologyItems } from "./inspection.js";
import { describeItem } from "./topology.js";

export function repairInput(feature, change) {
  const { field, value } = change;
  const path = change.path ?? [];
  const invalid = () => {
    throw Object.assign(localizedError("修复目标不存在", "Repair target not found"),
      { code: "INVALID_REPAIR_PATH", details: { featureId: feature.id, field, path } });
  };
  if (!lookup(feature.command).fields.some(f => f.key === field)) invalid();
  const inputs = { ...feature.inputs, [field]: structuredClone(feature.inputs[field]) };
  let parent = inputs, key = field;
  for (const part of path) {
    parent = parent[key];
    if (!parent || typeof parent !== "object" || !Object.hasOwn(parent, part) ||
        Array.isArray(parent) !== Number.isInteger(part)) invalid();
    key = part;
  }
  parent[key] = value;
  feature.inputs = inputs;
  const prefix = [field, ...path].join(".");
  feature.bindings = Object.fromEntries(Object.entries(feature.bindings).filter(([key]) => {
    const [location] = JSON.parse(key);
    return location !== prefix && !location.startsWith(prefix + ".");
  }));
  if (field === "file") feature.asset = undefined;
}

function replace(feature, input, value) {
  return { op: "repair", id: feature.id, field: input.field, ...(input.path.length && { path: input.path }), value };
}

function lostSource(model, feature, input, index, value) {
  const choices = [];
  const source = model.features.find(f => f.id === input.ref);
  if (feature.command === "assembly.compose") {
    return model.features.slice(0, index).filter(f => f.output === "Part" || f.command === "assembly.compose" && f.output)
      .map(f => ({ kind: "source", name: f.name,
        operations: [replace(feature, input, { ...value, ref: f.id })] }));
  }
  if (source && source !== feature)
    choices.push({ kind: "move", name: source.name, operations: [{ op: "move", id: source.id, before: feature.id }] });
  const field = lookup(feature.command).fields.find(f => f.key === input.field);
  for (const f of model.features.slice(0, index)) {
    if (f.suppressed || f.deferred || f.blockedBy?.length || !f.output) continue;
    if (Array.isArray(f.output) && !field.multiple) continue;
    if (value?.kind ? f.output !== "Part" : ![f.output].flat().every(type => accepts(field, type))) continue;
    const next = typeof value === "string" ? "@" + f.id : { ...value, ref: f.id };
    choices.push({ kind: "source", name: f.name, operations: [replace(feature, input, next)] });
  }
  return choices;
}

function geometryChoices(feature, input, value, details, objects) {
  const { ref, kind } = value;
  const source = objects.get(ref);
  const members = objects.members(ref);
  const uid = value.object ?? feature.bindings[JSON.stringify([details.path, ref, "item", value.item])]?.uid;
  const body = Array.isArray(source) ? source[members?.findIndex(m => m.uid === uid)] : source;
  if (!body || !["edges", "faces"].includes(kind)) return [];
  const items = topologyItems(body, kind);
  let indices = details.indices ?? details.candidates?.map(c => c.index).filter(Number.isInteger);
  if (!indices?.length) indices = Array.from(items, (_, i) => i);
  const base = { ref, kind, ...(uid && { object: uid }), ...(value.scope === "region" && { scope: value.scope }) };
  const choices = indices.filter(i => items[i]).map(index => ({
    kind: "geometry", ...describeItem(items[index], index),
    operations: [replace(feature, input, { ...base, index })],
  }));
  const field = lookup(feature.command).fields.find(f => f.key === input.field);
  if (details.reason === "split" && field?.multiple && details.commonSource && indices.length > 1)
    choices.push({ kind: "region", count: indices.length,
      operations: [replace(feature, input, { ...base, index: indices[0], scope: "region" })] });
  return choices;
}

function memberChoices(feature, input, value, details, objects) {
  if (!details.instance) {
    const { object, ...reference } = value;
    return (objects.members(details.ref) ?? []).map((member, index) => ({
      kind: "member", index, center: member.position,
      operations: [replace(feature, input, { ...reference, item: index })],
    }));
  }
  const changes = feature.overrides?.filter(d => d.instance === details.instance) ?? [];
  if (!changes.length) return [];
  const resets = changes.map(d => ({ ...d, op: "set_dimension", id: feature.id, value: null }));
  const choices = [{ kind: "inherit", operations: resets }];
  const members = isDrill(feature.command) ? feature.instances : feature.outputs;
  for (const [index, uid] of (details.available ?? []).entries()) {
    const member = members?.find(m => m.uid === uid);
    if (!member || member.uid === details.instance) continue;
    if (changes.some(d => feature.overrides.some(other => other.field === d.field && other.instance === member.uid))) continue;
    choices.push({ kind: "transfer", index, operations: [...resets,
      ...changes.map(d => ({ ...d, op: "set_dimension", id: feature.id, instance: member.uid }))] });
  }
  return choices;
}

function restoreParameter(old) {
  return { kind: "restore", name: old.id, operations: [
    { op: "set_parameter", id: old.id, value: old.definition, ...(old.unit && { unit: old.unit }) }] };
}

export function parameterIssue(error, previous, operations) {
  const path = error.details.path;
  const changed = new Set(operations.filter(op => ["set_parameter", "remove_parameter"].includes(op.op)).map(op => op.id));
  const choices = (previous?.parameters ?? []).filter(p => path.includes(p.id) && changed.has(p.id)).map(restoreParameter);
  const downstream = new Set(choices.flatMap(c => designGraph(previous, "parameter:" + c.name).downstream));
  const affected = (previous?.features ?? []).filter(f => downstream.has("feature:" + f.id)).map(f => ({ id: f.id, name: f.name }));
  return { code: error.code, message: error.localized, name: path.join(" → "), parameter: path.at(-1),
    causes: [...changed].filter(id => path.includes(id)).map(id => "parameter:" + id), affected, choices, dimensions: [] };
}

function parameterChoices(model, previous, feature, input) {
  const old = previous?.parameters.find(p => p.id === input.parameter);
  const choices = old ? [restoreParameter(old)] : [];
  for (const parameter of model.parameters) {
    const value = { parameter: parameter.id };
    const op = input.override ? { op: "set_dimension", id: feature.id, field: input.field,
      ...(input.instance && { instance: input.instance }), value } : replace(feature, input, value);
    choices.push({ kind: "parameter", name: parameter.id, operations: [op] });
  }
  return choices;
}

function repairs(error, model, previous, feature, index, input, objects) {
  const { code, details } = error;
  if (code === "INSTANCE_MISSING" && details.instance)
    return memberChoices(feature, input, null, details, objects);
  if (code === "INVALID_FEATURE_DIMENSION" && feature.overrides?.some(d => d.field === details.field && d.instance === details.instance))
    return [{ kind: "inherit", operations: [{ op: "set_dimension", id: feature.id, field: details.field,
      ...(details.instance && { instance: details.instance }), value: null }] }];
  if (!input) return [];
  const value = input.path.reduce((obj, part) => obj[part], feature.inputs[input.field]);
  if (code === "FEATURE_REFERENCE_MISSING") return lostSource(model, feature, input, index, value);
  if (code === "PARAMETER_MISSING") return parameterChoices(model, previous, feature, input);
  if (code === "INSTANCE_MISSING") return memberChoices(feature, input, value, details, objects);
  if (details.kind && ["REFERENCE_UNRESOLVED", "GEOMETRY_SELECTION_EMPTY", "GEOMETRY_SELECTION_AMBIGUOUS", "TOPOLOGY_MISSING"].includes(code)) {
    const target = value?.kind ? value : { ref: details.ref, kind: details.kind, object: details.object };
    return geometryChoices(feature, input, target, details, objects);
  }
  return [];
}

const formFields = new Map([
  ["part.shell", ["thickness"]], ["part.shellWalls", ["thickness", "wallThickness"]],
  ["part.rib", ["height", "thickness", "direction"]], ["part.loft", ["sections", "startTangent", "endTangent"]],
  ["surface.loftedCurves", ["sections", "startTangent", "endTangent"]], ["surface.loftRails", ["rails", "sections"]],
  ["part.sweep", ["path", "endScale", "twist", "up"]], ["part.helixSweep", ["path", "twist"]],
  ["surface.sweptCurve", ["path", "endScale", "twist", "up"]], ["surface.sweepRails", ["path", "rail"]],
  ["surface.thicken", ["thickness"]], ["surface.thickenBoth", ["thickness"]],
  ["surface.offsetSheet", ["distance"]], ["surface.extrudedCurve", ["height", "direction"]], ["surface.surfaceFillet", ["radius"]],
  ["part.offset", ["distance"]], ["part.roundOffset", ["distance"]], ["part.offsetFaces", ["distance"]],
  ["curve.wireFillet", ["radius"]], ["curve.wireOffset", ["distance"]], ["curve.sagittaArc", ["sagitta"]],
  ["curve.filletPolyline", ["radius"]], ["curve.radiusArc", ["radius"]], ["part.fillet", ["radius"]], ["part.g2Fillet", ["radius"]],
  ["part.variableFillet", ["start", "end"]], ["part.setback", ["radius", "setback"]],
  ["part.chamfer", ["distance"]], ["part.chamferLengths", ["distance", "length2"]],
  ["part.chamferAngle", ["distance", "angle"]], ["part.chamferCircles", ["distance"]],
  ["sketch.fillet", ["radius"]], ["sketch.chamfer", ["distance"]], ["sketch.offset", ["distance"]],
]);

function formFailure(feature, error, previous) {
  if (error.code !== "GEOMETRY_OPERATION_FAILED" || error.details.field) return [];
  const keys = formFields.get(feature.command);
  if (!keys) return [];
  const original = previous?.features.find(item => item.uid === feature.uid && item.command === feature.command);
  const prior = original && effectiveInputs(original);
  const input = error.details.inputs ?? feature.inputs;
  const fields = keys.filter(key => input[key] !== undefined);
  if (!prior) return fields;
  const changed = fields.filter(key => {
    const value = prior[key];
    return JSON.stringify(input[key]) !== JSON.stringify(value?.parameter ? previous.values[value.parameter] : value);
  });
  return changed.length ? changed : fields;
}

export function featureIssue(error, model, previous, index, objects, graph, operations) {
  const feature = model.features[index];
  const { details, code } = error;
  const links = feature.dependencies?.links ?? [];
  const fields = formFailure(feature, error, previous);
  const field = details.field ?? details.issues?.[0]?.key ?? (fields.length === 1 ? fields[0] : undefined);
  const effective = field && effectiveInputs(feature)[field];
  const input = links.find(link => code === "FEATURE_REFERENCE_MISSING" ? link.ref === details.id :
    code === "PARAMETER_MISSING" ? link.parameter === details.parameter :
      [link.field, ...link.path].join(".") === details.path) ?? links.find(l => l.field === field && l.instance === details.instance &&
        (!l.path.length || !fields.length) && (!l.parameter || l.parameter === effective?.parameter || l.path.length || l.instance))
      ?? (field ? { field, path: [] } : undefined);
  const affected = model.features.filter(f => graph.downstream.includes("feature:" + f.id)).map(f => ({ id: f.id, name: f.name }));
  const changed = new Set(operations.filter(op => op.id).map(op =>
    (["set_parameter", "remove_parameter"].includes(op.op) ? "parameter:" : "feature:") + op.id));
  const causes = graph.upstream.filter(key => changed.has(key));
  if (details.field === "mates") {
    const { mateId, mateIds, child, role, member, datum, reason, value, limits } = details;
    return { code, message: error.localized, featureId: feature.id, name: feature.name, command: feature.command,
      index, input: { field: "mates", path: [] }, mate: { mateId, mateIds, child, role, member, datum, reason, value, limits },
      choices: [], affected, dimensions: [], causes };
  }
  const choices = repairs(error, model, previous, feature, index, input, objects);
  const source = choices.length || input?.ref && !fields.length ? null : dimensionSource(feature, new Map(model.features.map(f => [f.id, f])));
  const memberId = details.instance ?? details.memberUid;
  const owner = previous?.features.find(f => f.id === (details.memberUid ? details.ref : feature.id));
  const members = owner?.instances ?? owner?.outputs;
  const member = memberId ? members?.findIndex(m => m.uid === memberId) : -1;
  const instance = member >= 0 && details.instance ? { uid: details.instance, count: members.length } : undefined;
  const dimensions = !source ? [] :
    traceDimensions(feature, source, instance, undefined, model.values).filter(d => Number.isFinite(d.value));
  dimensions.sort((a, b) => Number(b.field === field) - Number(a.field === field));
  return { code, message: error.localized, featureId: feature.id, name: feature.name, command: feature.command,
    ...(fields.length > 1 && { fields }), ...(details.issues?.length && { issues: details.issues }),
    ...(details.related && { related: details.related }),
    ...(details.reason && details.kind && { topology: { reason: details.reason, kind: details.kind, ref: details.ref,
      scope: details.scope, sources: details.sources, indices: details.indices ?? [] } }),
    ...(details.thickness && { thickness: details.thickness }),
    index, input, causes, affected, choices, dimensions, ...(memberId && { instance: memberId }),
    ...(member >= 0 && { memberIndex: member }) };
}
