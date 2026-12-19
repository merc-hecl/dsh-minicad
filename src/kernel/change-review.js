import { designObjects } from "../shared/design.js";
import { dimensionNames } from "../shared/dimensions.js";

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
  if (!model?.features.some(f => f.command === "part.polar")) return results;
  const output = new Set(designObjects({ featureModel: model }).filter(o => o.ref === model.output).flatMap(o => o.featureIds));
  for (const f of features.values()) {
    if (f.command !== "part.polar" || !output.has(f.id) || f.suppressed || f.deferred || f.blockedBy.length) continue;
    const { body, count, radius } = f.inputs;
    const seed = features.get(typeof body === "string" ? body.slice(1) : body.ref);
    if (!["part.hole", "part.counterbore", "part.countersink"].includes(seed?.command) || value(count) < 2) continue;
    const diameter = 2 * value(seed.inputs.sinkRadius ?? seed.inputs.boreRadius ?? seed.inputs.radius);
    const pitch = 2 * Math.abs(value(radius)) * Math.sin(Math.PI / value(count));
    if (Number.isFinite(diameter) && Number.isFinite(pitch))
      results.push({ featureId: f.id, name: f.name, diameter, pitch, clearance: pitch - diameter });
  }
  return results;
}

export function reviewChanges(before, after, changes, adjustments) {
  const model = after.featureModel;
  const parameters = [];
  const names = model && dimensionNames(model, model.features);
  for (const p of model?.parameters ?? []) {
    const from = before?.featureModel?.values[p.id];
    if (!Number.isFinite(p.definition) || from == null || from === p.value) continue;
    const label = model.properties?.[p.uid]?.label ?? names.get(p.id)?.label;
    const unit = p.unit ?? names.get(p.id)?.unit;
    parameters.push({ id: p.id, from, to: p.value, ...(unit && { unit }), ...(label && { label }) });
  }
  const measurements = (model?.requirements ?? after.requirements ?? []).map(r => ({
    id: r.id, name: r.name ?? r.id, status: r.status,
    ...(r.evidence?.result && { value: r.evidence.result.value, unit: r.evidence.result.unit }),
  }));
  return {
    baseRevision: before?.revision ?? 0, parameters, measurements, patterns: holePatterns(model),
    ...(adjustments?.length && { adjustments }),
    parts: changedMetrics(before?.parts, after.parts),
    ...(before?.metrics && { previousSize: [before.metrics.sizeX, before.metrics.sizeY, before.metrics.sizeZ] }),
    ...(after.metrics && { size: [after.metrics.sizeX, after.metrics.sizeY, after.metrics.sizeZ], volume: after.metrics.volume }),
    ...(before?.metrics && after.metrics && Number.isFinite(before.metrics.volume) && Number.isFinite(after.metrics.volume)
      ? { volumeDelta: after.metrics.volume - before.metrics.volume } : {}),
    ...(changes && { rebuilt: changes.rebuiltFeatureIds.length, reused: changes.reusedFeatureIds.length }),
  };
}
