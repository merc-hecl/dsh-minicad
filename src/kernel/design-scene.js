import * as c from "@classcad/smlibwasm";
import { designContext, commandContext, dependenciesOf } from "../shared/design.js";
import { encodePreview } from "../shared/preview.js";
import { topologyItems } from "./inspection.js";
import { previewShape } from "./model.js";
import { catalog, lookup } from "./commands.js";

export function datumShape(value) {
  const { origin, direction, xDir, yDir, normal } = value;
  const along = (d, length) => origin.map((v, i) => v + d[i] * length);
  if (direction) return c.Line(along(direction, -25), along(direction, 25));
  if (value.datum === "Plane") {
    const corner = (x, y) => origin.map((n, i) => n + 15 * (xDir[i] * x + yDir[i] * y));
    return c.Polyline(corner(-1, -1), corner(-1, 1), corner(1, 1), corner(1, -1), { close: true });
  }
  if (value.datum === "Frame") return [xDir, yDir, normal].map(d => c.Line(origin, along(d, 20)));
  return [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(d => c.Line(along(d, -1), along(d, 1)));
}

export function documentObjects(model, base, previous, results) {
  const prior = new Map(previous?.objects.map(o => [o.id, o]));
  const fingerprints = new Map(previous?.features.map(f => [f.id, f.fingerprint]));
  const consumed = new Set();
  function consume(input) {
    if (Array.isArray(input)) return input.forEach(consume);
    if (typeof input === "string" && input.startsWith("@")) consumed.add(input.slice(1));
    if (input?.ref) consumed.add(input.item == null ? input.ref : JSON.stringify([input.ref, input.item]));
  }
  for (const feature of model.features) {
    if (!feature.output || lookup(feature.command).output === "selection") continue;
    for (const field of lookup(feature.command).fields) {
      if (field.multiple !== undefined || ["axis", "plane", "vector", "members"].includes(field.type)) consume(feature.inputs[field.key]);
    }
  }
  const assembled = model.features.some(f => f.id === model.output && f.command === "assembly.compose");
  const visible = (ref, item) => ref === model.output || !assembled && !consumed.has(ref) && !consumed.has(JSON.stringify([ref, item]));
  const objects = base ? designContext(base, null).objects.map(obj => ({ ...obj, visible: visible("base", obj.item) })) : [];
  for (const feature of model.features) {
    if (!feature.output) continue;
    const list = Array.isArray(feature.output);
    const selection = lookup(feature.command).output === "selection";
    for (const [i, type] of [feature.output].flat().entries()) {
      const id = feature.outputs[i].uid;
      const saved = prior.get(id);
      let counts = saved?.counts;
      if (!selection && (!counts || fingerprints.get(feature.id) !== feature.fingerprint)) {
        const result = results.get(feature.id);
        const item = list ? result[i] : result;
        counts = item.datum ? { edges: { Axis: 1, Plane: 4, Frame: 3, Point: 3 }[type], faces: 0 } :
          item instanceof c.Mesh ? { faces: 1, edges: 0 } : { faces: item.faces().length, edges: topologyItems(item, "edges").length };
      }
      objects.push({ id, source: feature.outputs[i].source, counts, ref: feature.id, component: feature.component, type, selection,
        name: list && feature.external?.bodies?.[i].name || feature.name + (list ? " " + (i + 1) : ""), ...(list ? { item: i } : {}),
        visible: !selection && visible(feature.id, i) });
    }
  }
  return objects;
}

export function inspectContext(state, view, args) {
  const context = designContext(state, view);
  const model = state?.featureModel;
  const target = args.featureId ?? context.objects.find(item => item.id === context.active)?.ref;
  const commands = catalog(args).map(spec => commandContext(spec, context, model?.features ?? [], context.editing));
  const suggestions = commands.filter(cmd => cmd.available && cmd.score > 0).sort((a, b) => b.score - a.score);
  return { ...context, components: model?.components ?? [], rollback: model?.rollback, target,
    ...dependenciesOf(model, target), suggestions: suggestions.slice(0, 12).map(cmd => cmd.id),
    ...(args.command || args.group ? { commands } : {}) };
}

export function scenePreview(context, objects, interactive = false) {
  const ranges = [], shapes = [];
  let faceStart = 0, edgeStart = 0;
  for (const obj of context.objects) {
    if (!context.shown.includes(obj.id) || obj.selection) continue;
    const result = objects.get(obj.ref);
    const value = obj.item == null ? result : result[obj.item];
    const items = value.datum ? [datumShape(value)].flat() : [value];
    const snap = [], bounds = items.map(item => item.bbox()).reduce((a, b) => a.union(b));
    let faceCount = 0, edgeCount = 0;
    for (const item of items) {
      shapes.push(item);
      if (item instanceof c.Mesh) { faceCount++; continue; }
      faceCount += item.faces().length;
      for (const edge of topologyItems(item, "edges")) {
        if (!interactive && !value.datum) {
          for (const t of [0, 0.5, 1]) snap.push({ edge: edgeCount, type: t === 0.5 ? "mid" : "end", point: [...edge.pointAt(t)] });
          if (edge.geomType === "circle") snap.push({ edge: edgeCount, type: "center", point: [...edge.arcCenter] });
        }
        edgeCount++;
      }
    }
    const center = value.datum ? value.origin : [...bounds.center];
    snap.push({ type: "center", point: center });
    ranges.push({ ...obj, center, size: [...bounds.size], faceStart, faceCount, edgeStart, edgeCount, snap });
    faceStart += faceCount;
    edgeStart += edgeCount;
  }
  const preview = shapes.length ? Buffer.from(encodePreview(previewShape(shapes, { interactive }))).toString("base64") : null;
  return { ranges, preview };
}
