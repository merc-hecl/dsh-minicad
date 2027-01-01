import { fromStep } from "@classcad/smlibwasm";
import { externalBodies, externalBytes, externalSummary } from "./external.js";
import { cylindricalHole, direction } from "./inspection.js";

const tolerance = 1e-5;
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const distance = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));

function references(shape, external) {
  const datums = [], unresolved = [];
  const bodies = external.bodies ?? externalBodies(shape, external.stepSha256);
  for (const [i, body] of [shape].flat().entries()) {
    const member = bodies.length > 1 ? { item: i, member: bodies[i].key, name: bodies[i].name } : {};
    collect(body, member, datums, unresolved);
  }
  return { datums, unresolved };
}

function collect(shape, member, datums, unresolved) {
  for (const [index, face] of shape.faces().entries()) {
    try {
      if (face.geomType === "plane") {
        const normal = direction([...face.normalAt()]);
        const offset = dot(normal, [...face.center()]);
        datums.push({ kind: "plane", ...member, index, normal, offset });
      }
      if (face.geomType !== "cylinder") continue;
      const hole = cylindricalHole(shape, face);
      if (!hole) continue;
      const { center, diameter, axialSpan, axis: { direction: normal } } = hole;
      const origin = center.map((v, i) => v - dot(center, normal) * normal[i]);
      if (![...origin, axialSpan, diameter].every(Number.isFinite)) {
        unresolved.push({ ...member, index });
        continue;
      }
      datums.push({ kind: "hole", ...member, index, normal, origin, center, diameter, axialSpan });
    } catch { unresolved.push({ ...member, index }); }
  }
}

function difference(a, b) {
  if (a.kind !== b.kind || a.member !== b.member) return;
  const alignment = dot(a.normal, b.normal);
  if (a.kind === "plane") {
    if (alignment < 1 - 1e-10) return;
    return { shift: Math.abs(b.offset - a.offset) };
  }
  if (Math.abs(alignment) < 1 - 1e-10) return;
  return { shift: distance(a.origin, b.origin), diameterDelta: b.diameter - a.diameter,
    spanDelta: b.axialSpan - a.axialSpan, axialShift: Math.abs(dot(a.center, a.normal) - dot(b.center, a.normal)) };
}

function nearest(item, candidates) {
  let score = Infinity, match;
  for (const other of candidates) {
    const delta = difference(item, other);
    if (!delta) continue;
    const next = Math.hypot(...Object.values(delta));
    if (Math.abs(next - score) <= tolerance) match = null;
    else if (next < score) { score = next; match = other; }
  }
  return match;
}

function compare(previous, current) {
  const before = new Set(previous.datums), after = new Set(current.datums);
  const changes = [];
  for (const a of before) {
    for (const b of after) {
      const delta = difference(a, b);
      if (!delta || Object.values(delta).some(value => Math.abs(value) > tolerance)) continue;
      before.delete(a);
      after.delete(b);
      break;
    }
  }
  const paired = new Set();
  for (const from of before) {
    const to = nearest(from, after);
    if (!to || nearest(to, before) !== from) {
      changes.push({ kind: from.kind, status: to === undefined ? "missing" : "ambiguous", from });
      continue;
    }
    paired.add(to);
    const delta = difference(from, to);
    changes.push({ kind: from.kind, status: delta.shift > tolerance ? "moved" : "changed", from, to, ...delta });
  }
  for (const to of after) if (!paired.has(to)) changes.push({ kind: to.kind, status: "added", to });
  return changes;
}

function parameterChanges(before, after) {
  const parameters = doc => new Map(doc?.parameters.map(p => [p.name, p.expression]));
  const previous = parameters(before), current = parameters(after);
  const names = new Set([...previous.keys(), ...current.keys()]);
  return [...names].filter(name => previous.get(name) !== current.get(name))
    .map(name => ({ name, from: previous.get(name), to: current.get(name) }));
}

export function externalReview(previous, feature, folder, shape, edit) {
  const review = { ...externalSummary(feature), writeBack: !!edit?.writeBack };
  if (!previous?.external) return review;
  const bytes = externalBytes(folder, previous.external.stepSha256);
  const original = fromStep(bytes, { strict: true });
  try {
    const before = references(original, previous.external), after = references(shape, feature.external);
    const changes = compare(before, after);
    return { ...review, previous: externalSummary(previous), tolerance, changes,
      unresolved: { before: before.unresolved, after: after.unresolved },
      ...(feature.external.document && { parameters: parameterChanges(previous.external.document, feature.external.document) }) };
  } finally { for (const body of [original].flat()) body.dispose(); }
}

export function affectedFeatures(reviews, features) {
  for (const review of reviews) {
    const affected = new Set([review.id]);
    for (const item of features)
      if (item.dependencies?.features.some(id => affected.has(id))) affected.add(item.id);
    affected.delete(review.id);
    review.affected = [...affected];
  }
  return reviews;
}
