import { issuesFor } from "../shared/design.js";
import * as c from "@classcad/smlibwasm";
import { selector, validate } from "../shared/cad-schema.js";
import { localizedError } from "../shared/errors.js";
import { select, topologyItems } from "./inspection.js";
import { bindTopology, selectionTrace, unresolved } from "./topology.js";
import { solveSketch, requireSolution } from "./sketch-solver.js";

const vector = v => Array.isArray(v) && [2, 3].includes(v.length) && v.every(Number.isFinite);
const list = (items, accepts) => Array.isArray(items) && items.length > 0 && items.every(accepts);
const points = v => list(v, vector);
const numeric = v => list(v, Number.isFinite);
const literals = {
  number: Number.isFinite, int: Number.isInteger, bool: v => typeof v === "boolean",
  text: v => typeof v === "string", vector, points, numbers: numeric,
  grid: v => list(v, points) && v.every(row => row.length === v[0].length),
  pairs: v => list(v, pair => numeric(pair) && pair.length === 2),
};
const shapes = {
  part: v => v instanceof c.Part, shape: v => v instanceof c.Shape,
  sketch: v => v instanceof c.Sketch, mesh: v => v instanceof c.Mesh,
  surface: v => v instanceof c.Shell || v instanceof c.Face,
  face: v => v instanceof c.Face, edge: v => v instanceof c.Edge,
  wire: v => v instanceof c.Wire, curve: v => v instanceof c.Edge || v instanceof c.Wire,
};

export function invalid(path) {
  throw localizedError("无效的命令参数", "Invalid command input", ": " + path);
}

function selectTopology(body, input, context, path, object) {
  const { ref, kind, index, selector: filter, pick, derivedFrom, newSince, scope } = input;
  if (scope !== undefined && (!["single", "region"].includes(scope) || kind === "solids")) invalid(path);
  if (index !== undefined) {
    if (kind === "solids" || !Number.isInteger(index) || filter || pick !== undefined || derivedFrom !== undefined || newSince !== undefined) invalid(path);
    return bindTopology(body, input, context, path, object);
  }
  if (derivedFrom !== undefined && newSince !== undefined) invalid(path);
  const mode = derivedFrom !== undefined ? "derivedFrom" : newSince !== undefined ? "newSince" : "selector";
  if (kind === "solids" && mode !== "selector") invalid(path);
  const items = topologyItems(body, kind);
  const source = mode === "selector" ? null : reference(input[mode], context, path + "." + mode);
  const lineage = source ? items[mode](source) : items;
  for (const rule of [filter ?? {}].flat()) validate(rule, selector, path);
  const record = { path, ref, kind, mode, ...(object && { object }), ...(source && { source: input[mode] }),
    ...(filter && { selector: filter }), scope: scope ?? (filter?.one ? "single" : "region"), total: lineage.length };
  let selected;
  try { selected = select(body, kind, filter, body, lineage, !!source); }
  catch (error) {
    error.details = { ...error.details, ...record };
    if (error.code === "GEOMETRY_SELECTION_EMPTY") error.details.reason = "missing";
    if (error.code === "GEOMETRY_SELECTION_AMBIGUOUS" && !Array.isArray(filter)) {
      const matches = select(body, kind, { ...filter, one: false }, body, lineage);
      const trace = selectionTrace(items, matches, record);
      Object.assign(error.details, trace, { reason: trace.commonSource ? "split" : "ambiguous" });
    }
    throw error;
  }
  if (!selected.length) unresolved("missing", record, "TOPOLOGY_MISSING");
  if (pick !== undefined && kind !== "solids") {
    if (!Number.isInteger(pick) || scope === "region") invalid(path);
    return bindTopology(body, input, context, path, object, selected);
  }
  if (kind === "solids") return selected;
  const trace = selectionTrace(items, selected, record);
  if (trace.scope === "single" && selected.length !== 1)
    unresolved(trace.commonSource ? "split" : "ambiguous", trace, "GEOMETRY_SELECTION_AMBIGUOUS");
  context.evolution?.push(trace);
  return selected;
}

function reference(value, context, path) {
  if (Array.isArray(value)) return value.flatMap((v, i) => reference(v, context, path + "." + i));
  const input = typeof value === "string" && value.startsWith("@") ? { ref: value.slice(1) } : value;
  const { ref, kind, index, selector: filter, pick, derivedFrom, newSince } = input ?? {};
  let item = input?.item;
  if (!context.objects.has(ref)) invalid(path);
  let output = context.objects.get(ref);
  const members = context.objects.members?.(ref);
  const selection = context.objects.feature(ref)?.evolution?.find(t => t.path === "selection");
  if (selection && !kind && (item !== undefined || pick !== undefined || input.object)) {
    const source = context.objects.get(selection.ref);
    const body = Array.isArray(source) ? source[context.objects.members(selection.ref).findIndex(m => m.uid === selection.object)] : source;
    const position = input.object ? members.findIndex(m => m.uid === input.object) : item ?? pick;
    if (!body || !Number.isInteger(position) || position < 0 || input.scope !== undefined) invalid(path);
    return bindTopology(body, { ref: selection.ref, kind: selection.kind, pick: position }, context, path, selection.object, output);
  }
  if (members && (item !== undefined || input?.object)) {
    const key = JSON.stringify([path, ref, "item", item]);
    const uid = input.object ?? context.bindings[key]?.uid ?? members[item]?.uid;
    item = members.findIndex(member => member.uid === uid);
    if (item < 0) throw Object.assign(localizedError("引用的实例已失效", "Referenced instance unavailable"),
      { code: "INSTANCE_MISSING", details: { ref, path, memberUid: uid, available: members.map(m => m.uid) } });
    context.bindings[key] = { uid };
  }
  if (item !== undefined) {
    if (!Array.isArray(output) || !Number.isInteger(item) || !output[item]) invalid(path);
    output = output[item];
  }
  if (kind !== undefined) {
    if (!["faces", "edges", "solids"].includes(kind) || Array.isArray(output)) invalid(path);
    output = selectTopology(output, input, context, path, members?.[item]?.uid);
    if (kind !== "solids") return output;
  } else if (index !== undefined || filter || derivedFrom !== undefined || newSince !== undefined || input?.scope !== undefined) invalid(path);
  if (pick !== undefined) {
    if (!Array.isArray(output) || !Number.isInteger(pick) || !output[pick])
      throw Object.assign(localizedError("选取项已失效", "Picked item unavailable"),
        { code: "REFERENCE_UNRESOLVED", details: { path, ref, kind, pick } });
    output = output[pick];
  }
  return output;
}

function resolve(value, field, context) {
  const { key: path, type } = field;
  if (type === "members" || type === "mates") return value;
  if (type === "drawing") {
    const solution = solveSketch(value, undefined);
    requireSolution(solution);
    context.feature.solution = solution;
    return solution;
  }
  if (["axis", "plane", "vector"].includes(type) && (value?.ref || typeof value === "string" && value.startsWith("@"))) {
    const datum = reference(value, context, path);
    if (type === "vector" && ["Point", "Frame"].includes(datum.datum)) return datum.origin;
    if (type === "plane" && ["Plane", "Frame"].includes(datum.datum)) return new c.Plane(datum.origin, datum.xDir, datum.normal);
    if (type === "axis" && ["Axis", "Frame"].includes(datum.datum)) return new c.Axis(datum.origin, datum.direction ?? datum.normal);
    invalid(path);
  }
  if (Object.hasOwn(literals, type)) {
    if (!literals[type](value)) invalid(path + " (" + type + ")");
    return value;
  }
  if (type === "axis") {
    if (["X", "Y", "Z"].includes(value)) return c.Axis[value];
    if (vector(value?.origin) && vector(value.direction)) return new c.Axis(value.origin, value.direction);
    invalid(path);
  }
  if (type === "plane") {
    if (["XY", "XZ", "YZ", "YX", "ZX", "ZY"].includes(value)) return c.Plane[value];
    if (vector(value?.origin) && vector(value.normal)) return new c.Plane(value.origin, value.xDir, value.normal);
    invalid(path);
  }
  if (type === "file") return context.file(value);
  const multiple = type.endsWith("s");
  const accepts = shapes[type === "sketches" ? "sketch" : multiple ? type.slice(0, -1) : type];
  const geometry = !multiple && ["faces", "edges"].includes(value?.kind) && value.scope === undefined ?
    { ...value, scope: "single" } : value;
  let result = [reference(geometry, context, path)].flat();
  if (multiple && ["faces", "edges"].includes(type) && Array.isArray(value) && value.length > 1 && result.every(accepts))
    result = new c.ShapeList().union(result);
  if (!multiple && result.length > 1) {
    const ref = typeof value === "string" ? value.slice(1) : value?.ref;
    const trace = context.evolution?.find(t => t.path === path) ??
      context.objects.feature(ref)?.evolution?.find(t => t.path === "selection");
    if (trace) unresolved(trace.commonSource ? "split" : "ambiguous",
      { ...trace, path, scope: "single" }, "GEOMETRY_SELECTION_AMBIGUOUS");
  }
  if (!list(result, item => accepts(item) || field.acceptsMesh && shapes.mesh(item)) || (!multiple && result.length !== 1)) invalid(path + " (" + type + ")");
  if (result.length < field.minItems) invalid(path);
  return multiple ? result : result[0];
}

export function executeCommand(spec, inputs, context) {
  const issues = issuesFor(spec, inputs);
  if (issues.length) throw Object.assign(localizedError("命令参数不符合要求", "Invalid command inputs", ": " + issues.map(i => i.key).join(", ")),
    { code: "INVALID_COMMAND_INPUT", details: { command: spec.id, issues } });
  const args = {};
  for (const key of Object.keys(inputs)) if (!spec.fields.some(field => field.key === key)) invalid(key);
  for (const field of spec.fields) {
    const { key, required } = field;
    if (!Object.hasOwn(inputs, key)) {
      if (required) invalid(key);
      continue;
    }
    try { args[key] = resolve(inputs[key], field, context); }
    catch (error) {
      error.details = { field: key, expectedType: field.type, ...error.details };
      throw error;
    }
  }
  let result;
  context.trace?.set(context.feature.id, { args });
  try { result = spec.run(args, context); }
  catch (error) {
    error.code ??= "GEOMETRY_OPERATION_FAILED";
    error.details = { command: spec.id, inputs, topology: context.evolution, ...error.details };
    throw error;
  }
  if (spec.output === "selection" && context.evolution && result?.length && args.body) {
    const kind = result[0] instanceof c.Face ? "faces" : "edges";
    const items = topologyItems(args.body, kind);
    const ref = typeof inputs.body === "string" ? inputs.body.slice(1) : inputs.body.ref;
    const member = context.bindings[JSON.stringify(["body", ref, "item", inputs.body.item])]?.uid;
    const sources = spec.id === "select.region" && context.evolution.length === 1 && context.evolution[0].sources;
    context.evolution.push(selectionTrace(items, result, { path: "selection", ref, kind, mode: spec.id,
      scope: "region", ...(sources && { sources }), ...(member && { object: member }) }));
  }
  if (result == null || (spec.mode === "feature" && Array.isArray(result) && !result.length)) invalid(spec.id);
  return result;
}

export function dependencies(spec, inputs, overrides) {
  const features = new Set(), parameters = new Set();
  const links = [];
  function scan(input, geometry, field, path) {
    const ref = geometry && (typeof input === "string" && input.startsWith("@") ? input.slice(1) : input?.ref);
    if (typeof ref === "string") {
      features.add(ref);
      links.push({ field, path, ref });
    }
    if (!input || typeof input !== "object") return;
    if (typeof input.parameter === "string") {
      parameters.add(input.parameter);
      links.push({ field, path, parameter: input.parameter });
    }
    const array = Array.isArray(input);
    for (const [key, item] of Object.entries(input))
      scan(item, geometry && (array || key === "derivedFrom" || key === "newSince"), field, [...path, array ? Number(key) : key]);
  }
  for (const { key, type, contract } of spec.fields) {
    if (contract?.schema && (type !== "mates" || inputs[key] !== undefined)) validate(inputs[key], contract.schema, key);
    scan(inputs[key], type === "vector" || !Object.hasOwn(literals, type) && type !== "file" && type !== "drawing", key, []);
  }
  for (const { field, instance, value } of overrides ?? []) {
    if (!value?.parameter) continue;
    parameters.add(value.parameter);
    links.push({ field, path: [], parameter: value.parameter, override: true, ...(instance && { instance }) });
  }
  return { features: [...features], parameters: [...parameters], links };
}
