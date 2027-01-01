import { designObjects } from "../shared/design.js";
import { isDeepStrictEqual } from "node:util";
import { dimensionNames } from "../shared/dimensions.js";
import { dimensionSource, effectiveDimensions, effectiveInputs, isDrill, layouts } from "../shared/feature-dimensions.js";

function dimensions(part) {
  if (!part) return null;
  const { size, center, volume, faceCount } = part;
  return { size, center, volume, faceCount };
}

const different = (a, b) => Math.abs(a - b) > Math.max(1e-7, Math.max(Math.abs(a), Math.abs(b)) * 1e-9);
const moved = (a, b) => a.some((n, i) => different(n, b[i]));

export function changedMetrics(before, after) {
  const old = new Map(before?.map(p => [p.id, p]));
  const next = new Map(after?.map(p => [p.id, p]));
  const changes = [];
  for (const id of new Set([...old.keys(), ...next.keys()])) {
    const a = old.get(id), b = next.get(id);
    const change = !a ? "added" : !b ? "removed" : "modified";
    if (a && b && !moved(a.size, b.size) && !moved(a.center, b.center) &&
      !different(a.volume, b.volume) && a.faceCount === b.faceCount) continue;
    changes.push({ id, name: (b ?? a).name, change, before: dimensions(a), after: dimensions(b) });
  }
  return changes;
}

function holePatterns(model) {
  const features = new Map(model?.features.map(f => [f.id, f]));
  const value = field => field?.parameter ? model.values[field.parameter] : field;
  const results = [];
  if (!model?.features.some(f => layouts.get(f.command) === "polar")) return results;
  const output = new Set(designObjects({ featureModel: model }).filter(o => o.ref === model.output).flatMap(o => o.featureIds));
  for (const f of features.values()) {
    if (layouts.get(f.command) !== "polar" || !output.has(f.id) || f.suppressed || f.deferred || f.blockedBy.length) continue;
    const { count, radius } = f.inputs;
    const seed = dimensionSource(f, features);
    const drill = isDrill(f.command);
    if (value(count) < 2 || !drill && !["part.hole", "part.counterbore", "part.countersink"].includes(seed?.command)) continue;
    const base = effectiveInputs(seed);
    const members = drill ? f.instances : f.outputs;
    const diameters = members.map(member => {
      const d = { ...base, ...effectiveDimensions(f, member.uid) };
      return drill ? value(d.sinkDiameter ?? d.boreDiameter ?? d.diameter) : 2 * value(d.sinkRadius ?? d.boreRadius ?? d.radius);
    });
    const spacing = 2 * Math.abs(value(radius)) * Math.sin(Math.PI / value(count));
    let minimum;
    for (const [i, diameter] of diameters.entries()) {
      const j = (i + 1) % members.length;
      const pitch = drill ? Math.hypot(...members[i].position.map((n, k) => n - members[j].position[k])) : spacing;
      const clearance = pitch - (diameter + diameters[j]) / 2;
      if (!minimum || clearance < minimum.clearance)
        minimum = { diameter, otherDiameter: diameters[j], pitch, clearance };
    }
    if (Number.isFinite(minimum?.clearance)) results.push({ featureId: f.id, name: f.name, ...minimum });
  }
  return results;
}

function assemblyChanges(before, after) {
  function slots(model) {
    const definitions = new Map(model?.features.map(f => [f.id, f]));
    return new Map(model?.assembly?.instances.map(item => [JSON.stringify(item.path), {
      item, source: item.partId && definitions.get(item.ref).fingerprint,
    }]));
  }
  const from = slots(before), to = slots(after);
  const changes = [];
  for (const key of new Set([...from.keys(), ...to.keys()])) {
    const a = from.get(key), b = to.get(key);
    if (isDeepStrictEqual(a, b)) continue;
    const change = !a ? "added" : !b ? "removed" : a.item.ref !== b.item.ref ? "replaced" : "modified";
    changes.push({ path: (b ?? a).item.path, change, from: a?.item.code, to: b?.item.code });
  }
  const { bom, dof, mates, mobility } = after.assembly;
  return { changes, bom, dof, mates, mobility };
}

export function reviewChanges(before, after, changes, adjustments) {
  const model = after.featureModel;
  const owners = new Map(model?.features.map(f => [f.uid, f]));
  const topology = (changes?.topology ?? []).flatMap(({ uid, change, before, after }) => {
    if (!before || !after || change === "updated" && before.indices.length === after.indices.length && before.scope === after.scope) return [];
    const owner = owners.get(uid.split(":")[0]);
    if (!owner || owner.command === "select.region" && after.path !== "selection") return [];
    return [{ uid, change, featureId: owner.id, name: owner.name, path: after.path, kind: after.kind,
      scope: after.scope, from: before.indices.length, to: after.indices.length,
      ...(after.kind === "faces" ? { area: after.area } : { length: after.length }) }];
  });
  const parameters = [];
  const names = model && dimensionNames(model, model.features);
  for (const p of model?.parameters ?? []) {
    const from = before?.featureModel?.values[p.id];
    if (!Number.isFinite(p.definition) || from == null || from === p.value) continue;
    const label = model.properties?.[p.uid]?.label ?? names.get(p.id)?.label;
    const unit = p.unit ?? names.get(p.id)?.unit;
    parameters.push({ id: p.id, from, to: p.value, ...(unit && { unit }), ...(label && { label }) });
  }
  return {
    baseRevision: before?.revision ?? 0, parameters, patterns: holePatterns(model),
    ...(model?.assembly && { assembly: assemblyChanges(before?.featureModel, model) }),
    ...(topology.length && { topology }),
    ...(changes?.external && { external: changes.external }),
    ...(adjustments?.length && { adjustments }),
      ...(changes?.blocked?.length && { blocked: changes.blocked }),
      ...(changes?.edits?.length && { edits: changes.edits }),
    parts: changedMetrics(before?.parts, after.parts),
    ...(before?.metrics && { previousSize: [before.metrics.sizeX, before.metrics.sizeY, before.metrics.sizeZ] }),
    ...(after.metrics && { size: [after.metrics.sizeX, after.metrics.sizeY, after.metrics.sizeZ], volume: after.metrics.volume }),
    ...(before?.metrics && after.metrics && Number.isFinite(before.metrics.volume) && Number.isFinite(after.metrics.volume)
      ? { volumeDelta: after.metrics.volume - before.metrics.volume } : {}),
    ...(changes && { rebuilt: changes.rebuiltFeatureIds.length, reused: changes.reusedFeatureIds.length }),
  };
}
