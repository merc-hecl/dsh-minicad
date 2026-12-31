import { issuesFor } from "../shared/design.js";
import * as c from "@classcad/smlibwasm";
import { selector, validate } from "../shared/cad-schema.js";
import { localizedError } from "../shared/errors.js";
import { select, topologyItems } from "./inspection.js";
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

function signature(item, box) {
  const center = [...item.center()], size = [...box.size], min = [...box.min];
  const direction = item.geomType === "plane" ? [...item.normalAt()] : item.geomType === "line" ? [...item.direction] : [];
  const extent = [...item.bbox().size].map((n, i) => size[i] > 1e-8 ? n / size[i] : 0);
  return { type: item.geomType, direction, extent, center: center.map((n, i) => size[i] > 1e-8 ? (n - min[i]) / size[i] : 0) };
}

function boundItem(body, kind, index, bindings, path, ref, member, evolution) {
  const items = topologyItems(body, kind);
  const key = JSON.stringify([path, ref, kind, index, member]);
  const anchor = bindings[key], box = body.bbox();
  if (!anchor) {
    if (!Number.isInteger(index) || !items[index])
      throw Object.assign(localizedError("引用的几何不存在", "Referenced geometry not found"),
        { code: "REFERENCE_UNRESOLVED", details: { path, ref, kind, index } });
    bindings[key] = signature(items[index], box);
    evolution?.push({ path, ref, kind, mode: "binding", indices: [index] });
    return items[index];
  }
  const matches = Array.from(items).filter(item => item.geomType === anchor.type).map(item => {
    const { center, direction, extent } = signature(item, box);
    const dot = direction.reduce((sum, n, i) => sum + n * anchor.direction[i], 0);
    const deviation = direction.length ? 1 - (kind === "edges" ? Math.abs(dot) : dot) : 0;
    const sizeDifference = Math.hypot(...extent.map((n, i) => n - anchor.extent[i]));
    return { item, index: items.indexOf(item), center: [...item.center()], distance: Math.hypot(...center.map((n, i) => n - anchor.center[i])) + deviation + sizeDifference * 0.15 };
  }).sort((a, b) => a.distance - b.distance);
  if (!matches.length || matches[0].distance > 0.25 || matches[1]?.distance - matches[0].distance < 1e-6)
    throw Object.assign(localizedError("几何引用已失效或存在多个匹配项，请重新选择", "Geometry missing or ambiguous. Reselect geometry", ": " + path),
      { code: "REFERENCE_UNRESOLVED", details: { path, ref, kind, index, candidates: matches.slice(0, 5).map(({ index, center, distance }) => ({ index, center, distance })) } });
  evolution?.push({ path, ref, kind, mode: "binding", indices: [matches[0].index] });
  return matches[0].item;
}

function reference(value, context, path) {
  if (Array.isArray(value)) return value.flatMap((v, i) => reference(v, context, path + "." + i));
  const input = typeof value === "string" && value.startsWith("@") ? { ref: value.slice(1) } : value;
  const { ref, kind, index, selector: filter, pick, derivedFrom, newSince } = input ?? {};
  let item = input?.item;
  if (!context.objects.has(ref)) invalid(path);
  let output = context.objects.get(ref);
  const members = context.objects.members?.(ref);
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
    if (derivedFrom !== undefined || newSince !== undefined) {
      if (index !== undefined || kind === "solids" || derivedFrom !== undefined && newSince !== undefined) invalid(path);
      const mode = derivedFrom !== undefined ? "derivedFrom" : "newSince";
      const source = reference(input[mode], context, path + "." + mode);
      const items = topologyItems(output, kind);
      const lineage = items[mode](source);
      for (const rule of [filter ?? {}].flat()) validate(rule, selector, path);
      output = filter ? select(output, kind, filter, output, lineage, true) : lineage;
      const indices = Array.from(output, value => items.findIndex(item => value.equals(item)));
      const record = { path, ref, kind, mode, source: input[mode], indices, total: lineage.length };
      context.evolution?.push(record);
      if (!output.length) throw Object.assign(localizedError("拓扑引用无匹配结果", "No matching topology"),
        { code: "TOPOLOGY_MISSING", details: record });
    } else if (index !== undefined) {
      if (kind === "solids" || filter) invalid(path);
      output = boundItem(output, kind, index, context.bindings, path, ref, item, context.evolution);
    } else {
      for (const rule of [filter ?? {}].flat()) validate(rule, selector, path);
      try { output = select(output, kind, filter); }
      catch (error) {
        error.details = { ...error.details, path, ref, kind };
        if (error.code === "GEOMETRY_SELECTION_AMBIGUOUS" && !Array.isArray(filter)) {
          const items = topologyItems(output, kind);
          const matches = select(output, kind, { ...filter, one: false });
          error.details.indices = Array.from(matches, item => items.findIndex(s => s.equals(item)));
        }
        throw error;
      }
    }
  } else if (index !== undefined || filter || derivedFrom !== undefined || newSince !== undefined) invalid(path);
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
  const result = [reference(value, context, path)].flat();
  if (!multiple && result.length > 1 && value?.kind) {
    const body = context.objects.get(value.ref);
    const items = Array.isArray(body) ? [] : topologyItems(body, value.kind);
    throw Object.assign(localizedError("请指定唯一的几何引用", "Select one geometry reference"),
      { code: "GEOMETRY_SELECTION_AMBIGUOUS", details: { path, ref: value.ref, kind: value.kind, matchCount: result.length,
        indices: items.length ? result.map(item => items.findIndex(s => s.equals(item))) : [] } });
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
    context.evolution.push({ path: "selection", ref, kind, mode: spec.id,
      indices: Array.from(result, value => items.findIndex(item => item.equals(value))) });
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
    if (type === "drawing") validate(inputs[key], contract.schema, key);
    scan(inputs[key], type === "vector" || !Object.hasOwn(literals, type) && type !== "file" && type !== "drawing", key, []);
  }
  for (const { field, instance, value } of overrides ?? []) {
    if (!value?.parameter) continue;
    parameters.add(value.parameter);
    links.push({ field, path: [], parameter: value.parameter, override: true, ...(instance && { instance }) });
  }
  return { features: [...features], parameters: [...parameters], links };
}
