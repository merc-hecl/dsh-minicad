import * as cad from "@classcad/smlibwasm";
import { localizedError } from "../shared/errors.js";
import { topologyItems } from "./inspection.js";

export const copies = new Set(["part.translate", "part.rotate", "part.scale", "part.mirror"]);

export function replayMatches(original, candidates) {
  const near = (x, y) => Math.abs(x - y) < 1e-6 * Math.max(1, Math.abs(x), Math.abs(y));
  const signature = x => [x.area ?? x.length, ...x.center(), ...x.bbox().size];
  const values = signature(original);
  const matches = candidates.filter(candidate => (candidate.geomType === original.geomType ||
    candidate.geomType === "bspline" || original.geomType === "bspline") &&
    signature(candidate).every((n, i) => near(n, values[i])));
  const exact = matches.filter(item => item.geomType === original.geomType);
  if (exact.length || !(original instanceof cad.Face || original instanceof cad.Edge)) return exact;
  // SMP can simplify a swept B-spline to an analytic surface.
  const samples = item => item instanceof cad.Face
    ? [item.interiorPoint(), ...item.edges().map(edge => edge.pointAt(0.5))]
    : [0, 0.25, 0.5, 0.75, 1].map(t => item.pointAt(t));
  const onShape = (a, b) => samples(a).every(p => b.distanceTo(p) < 1e-6);
  return matches.filter(item => onShape(original, item) && onShape(item, original));
}

export function transformItem(item, command, args, inverse) {
  const { by, axis, angle, plane, origin, factor } = args;
  if (command === "part.translate") return item.translate(...(inverse ? by.map(n => -n) : by));
  if (command === "part.rotate") return item.rotate(axis, inverse ? -angle : angle);
  if (command === "part.scale") return item.scale(inverse ? 1 / factor : factor, origin);
  return item.mirror(plane);
}

export function describeItem(item, index) {
  return { index, type: item.geomType, center: [...item.center()],
    ...(item instanceof cad.Face ? { area: item.area } : { length: item.length }),
    ...(item.geomType === "plane" && { normal: [...item.normalAt()] }) };
}

export function selectionTrace(items, selected, record) {
  const indices = Array.from(selected, s => items.findIndex(item => s.equals(item)));
  const metric = record.kind === "faces" ? "area" : "length";
  const members = Array.from(selected, (item, i) => describeItem(item, indices[i]));
  const commonSource = selected.length > 1 && (record.sources?.length === 1 ||
    new cad.ShapeList(...selected).derivedFrom(selected[0]).length === selected.length);
  return { ...record, indices, members, commonSource, [metric]: members.reduce((sum, item) => sum + item[metric], 0) };
}

const messages = {
  missing: ["引用的几何已消失，请重新选择", "Referenced geometry disappeared. Reselect geometry"],
  split: ["引用的几何已分裂，请重新选择", "Referenced geometry split. Reselect geometry"],
  merged: ["引用的几何已合并，请重新选择", "Referenced geometry merged. Reselect geometry"],
  ambiguous: ["几何引用不唯一，请重新选择", "Ambiguous geometry. Reselect geometry"],
};

export function unresolved(reason, record, code = "REFERENCE_UNRESOLVED") {
  throw Object.assign(localizedError(...messages[reason], ": " + record.path), {
    code, details: { ...record, reason, matchCount: record.indices?.length ?? 0 },
  });
}

function signature(item, box) {
  const center = [...item.center()], size = [...box.size], min = [...box.min];
  const direction = item.geomType === "plane" ? [...item.normalAt()] : item.geomType === "line" ? [...item.direction] : [];
  const extent = [...item.bbox().size].map((n, i) => size[i] > 1e-8 ? n / size[i] : 0);
  return { type: item.geomType, direction, extent, center: center.map((n, i) => size[i] > 1e-8 ? (n - min[i]) / size[i] : 0) };
}

function closest(items, anchor, box, record) {
  const matches = Array.from(items).filter(item => item.geomType === anchor.type).map(item => {
    const { center, direction, extent } = signature(item, box);
    const dot = direction.reduce((sum, n, i) => sum + n * anchor.direction[i], 0);
    const deviation = direction.length ? 1 - (item instanceof cad.Edge ? Math.abs(dot) : dot) : 0;
    const sizeDifference = Math.hypot(...extent.map((n, i) => n - anchor.extent[i]));
    return { item, distance: Math.hypot(...center.map((n, i) => n - anchor.center[i])) + deviation + sizeDifference * 0.15 };
  }).sort((a, b) => a.distance - b.distance);
  if (!matches.length || matches[0].distance > 0.25) unresolved("missing", record);
  if (matches[1]?.distance - matches[0].distance < 1e-6) unresolved("ambiguous", record);
  return matches[0].item;
}

function bodies(objects, ref) {
  const value = objects.get(ref);
  if (!Array.isArray(value)) return [{ body: value }];
  return value.map((body, i) => ({ body, object: objects.members(ref)?.[i]?.uid }));
}

function descendantsOrSelf(items, sources) {
  const matches = items.derivedFrom(sources);
  return matches.length ? matches : items.intersection(sources);
}

export function sources(objects, ref, object, body, item, kind) {
  const roots = new Map();
  const visited = new Set();
  function visit(ref, object, body, item, transforms) {
    const feature = objects.feature(ref);
    const { command, uid } = feature ?? {};
    const key = JSON.stringify([ref, object, transforms, item.geomType, [...item.center()], [...item.bbox().size]]);
    if (visited.has(key)) return;
    visited.add(key);
    const trace = objects.trace?.get(ref);
    function add(source, match, instance, adjacent) {
      const identity = { ref, ...(uid && { uid, command }), ...(object && { object }), ...(instance && { instance }),
        ...(adjacent?.length && { adjacent }), transforms };
      const anchor = signature(match, source.bbox());
      roots.set(JSON.stringify([identity, anchor]), { ...identity, anchor });
    }
    let found = false;
    for (const [i, tool] of (trace?.tools ?? []).entries()) {
      for (const match of topologyItems(tool, kind).derivedFrom(item)) {
        add(tool, match, feature.instances?.[i]?.uid ?? uid);
        found = true;
      }
    }
    const copy = copies.has(command);
    const original = copy ? transformItem(item, command, trace.args, true) : item;
    for (const parent of feature?.dependencies.features ?? []) {
      for (const source of bodies(objects, parent)) {
        if (!(source.body instanceof cad.Part)) continue;
        if (copy && source.body !== trace.args.body) continue;
        const items = topologyItems(source.body, kind);
        const matches = copy ? replayMatches(original, items) : items.derivedFrom(original);
        for (const match of matches) {
          visit(parent, source.object, source.body, match, copy ? [ref, ...transforms] : transforms);
          found = true;
        }
      }
    }
    if (found) return;
    const adjacent = kind === "edges" && body instanceof cad.Part && feature?.dependencies.features.length ?
      Array.from(body.faces()).filter(face => face.edges().some(edge => edge.equals(item)))
        .flatMap(face => sources(objects, ref, object, body, face, "faces"))
        .filter(source => source.ref !== ref || source.instance) : [];
    add(body, item, undefined, adjacent);
  }
  visit(ref, object, body, item, []);
  return [...roots.values()];
}

function descendants(objects, source, record, items, kind) {
  const { ref, uid, command, instance, object, transforms, anchor } = source;
  const feature = objects.feature(ref);
  if (feature?.uid !== uid || feature?.command !== command || !objects.has(ref)) unresolved("missing", record);
  const index = instance === uid ? 0 : feature?.instances?.findIndex(m => m.uid === instance);
  const body = instance ? objects.trace.get(ref)?.tools?.[index] : bodies(objects, ref).find(b => b.object === object)?.body;
  if (!body) unresolved("missing", record);
  let candidates = topologyItems(body, kind);
  for (const neighbor of source.adjacent ?? []) {
    const faces = descendants(objects, neighbor, record, body.faces(), "faces");
    candidates = candidates.intersection(faces.edges());
  }
  let matches = [closest(candidates, anchor, body.bbox(), record)];
  for (const id of transforms) {
    const step = objects.feature(id);
    const args = objects.trace.get(id)?.args;
    if (!args || !copies.has(step.command)) unresolved("missing", record);
    const parents = descendantsOrSelf(topologyItems(args.body, kind), matches);
    const copied = topologyItems(objects.get(id), kind);
    matches = parents.map(item => {
      const choices = replayMatches(transformItem(item, step.command, args, false), copied);
      if (choices.length !== 1) unresolved(choices.length ? "ambiguous" : "missing", record);
      return choices[0];
    });
  }
  return descendantsOrSelf(items, matches);
}

export function bindTopology(body, input, context, path, object, allowed) {
  const { ref, kind, index, pick, scope = "single" } = input;
  const { objects, bindings } = context;
  const items = topologyItems(body, kind);
  const key = JSON.stringify([path, ref, kind, index ?? ["pick", pick], object]);
  const record = { path, ref, kind, mode: "binding", scope, ...(object && { object }),
    ...(index !== undefined ? { index } : { pick }) };
  let binding = bindings[key];
  let selected;
  if (!binding?.sources) {
    if (binding) selected = closest(items, binding, body.bbox(), record);
    else selected = allowed ? allowed[pick] : items[index];
    if (!selected) unresolved("missing", record);
    const roots = sources(objects, ref, object, body, selected, kind);
    binding = { sources: roots, anchor: signature(selected, body.bbox()) };
    bindings[key] = binding;
  }
  record.sources = binding.sources;
  let family = new cad.ShapeList();
  for (const root of binding.sources) {
    const matches = selected && !root.transforms.length ? descendantsOrSelf(items, [selected]) : descendants(objects, root, record, items, kind);
    if (!matches.length) unresolved("missing", record);
    family = family.union(matches);
  }
  binding.count ??= family.length;
  record.total = family.length;
  const candidates = allowed ? family.intersection(allowed) : family;
  const report = selectionTrace(items, candidates, record);
  if (!candidates.length) unresolved("missing", report);
  if (scope === "single" && family.length !== binding.count)
    unresolved(family.length > binding.count ? "split" : "merged", report);
  if (!selected) {
    for (const candidate of candidates) {
      const roots = sources(objects, ref, object, body, candidate, kind);
      if (roots.length > binding.sources.length) unresolved("merged", report);
    }
  }
  if (scope === "region") {
    context.evolution?.push(report);
    return candidates;
  }
  selected ??= family.length === 1 ? family[0] : closest(family, binding.anchor, body.bbox(), report);
  if (!candidates.some(item => item.equals(selected))) unresolved("missing", report);
  context.evolution?.push(selectionTrace(items, [selected], record));
  return selected;
}
