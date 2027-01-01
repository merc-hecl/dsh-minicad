import { Axis, Location } from "@classcad/smlibwasm";
import { localizedError } from "../shared/errors.js";
import { direction } from "./inspection.js";

const axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const norm = v => Math.hypot(...v);
const dot = (a, b) => a.reduce((s, n, i) => s + n * b[i], 0);
const cross = ([x, y, z], [u, v, w]) => [y*w - z*v, z*u - x*w, x*v - y*u];
const add = (a, b, k = 1) => a.map((n, i) => n + k*b[i]);
const project = (a, b) => add(a, b, -dot(a, b));
const radians = Math.PI / 180;
const epsilon = 1e-8;
const angle = (a, b) => Math.atan2(norm(cross(a, b)), dot(a, b));
const turn = (axis, rad) => Location.about(new Axis([0, 0, 0], axis), rad / radians);
const rotate = (pose, v) => [...pose.rotateVector(v)];

function basis(rows) {
  const result = [];
  for (const row of rows) {
    const normal = result.reduce(project, row);
    if (norm(normal) > epsilon) result.push(direction(normal));
  }
  return result;
}

function free(rows) {
  const locked = basis(rows);
  return basis([...locked, ...axes]).slice(locked.length);
}

function conflict(mates) {
  const ids = mates.map(m => m.id);
  throw Object.assign(localizedError("装配配合冲突", "Conflicting assembly mates", ": " + ids.join(", ")),
    { code: "MATE_CONFLICT", details: { field: "mates", mateIds: ids, child: mates[0].child } });
}

function refineAngles(rotation, constraints) {
  for (let step = 0; step < 80; step++) {
    let maximum = 0;
    for (const c of constraints) {
      const from = rotate(rotation, c.follower);
      const delta = angle(from, c.base) - c.angle;
      if (Math.abs(delta) <= epsilon / 4) continue;
      const axis = cross(from, c.base);
      rotation = turn(norm(axis) > epsilon ? direction(axis) : free([from])[0], delta).mul(rotation);
      maximum = Math.max(maximum, Math.abs(delta));
    }
    if (maximum <= epsilon / 4) break;
  }
  return rotation;
}

function alignDirections(initial, constraints, first) {
  const rotation = refineAngles(initial, [first]);
  const spin = first.base;
  for (const c of constraints) {
    const from = rotate(rotation, c.follower);
    const a = project(from, spin), b = project(c.base, spin);
    const length = norm(a) * norm(b);
    if (length < epsilon) continue;
    const cosine = (Math.cos(c.angle) - dot(from, spin)*dot(c.base, spin)) / length;
    const arc = c.angle ? Math.acos(Math.max(-1, Math.min(1, cosine))) : 0;
    const theta = Math.atan2(dot(spin, cross(a, b)), dot(a, b));
    const signed = theta < 0 ? -arc : arc;
    const candidate = turn(spin, theta - signed).mul(rotation);
    if (!arc || constraints.every(item =>
      Math.abs(angle(rotate(candidate, item.follower), item.base) - item.angle) <= epsilon)) return candidate;
    return turn(spin, theta + signed).mul(rotation);
  }
  return rotation;
}

function orientation(pose, constraints, mates) {
  const initial = new Location([0, 0, 0], pose.rotation);
  const first = constraints.find(c => !c.angle);
  const rotation = first ? alignDirections(initial, constraints, first) : refineAngles(initial, constraints);
  const rows = [];
  for (const c of constraints) {
    const actual = rotate(rotation, c.follower);
    if (Math.abs(angle(actual, c.base) - c.angle) > epsilon) conflict(mates);
    if (c.angle) rows.push(direction(cross(actual, c.base)));
    else rows.push(...free([c.base]));
  }
  return { rotation, rotations: free(rows) };
}

export function solveDatums(pose, mates) {
  if (!mates.length) return { pose, translations: axes, rotations: axes, pivot: [...pose.position] };
  const constraints = mates.map(({ base, follower, kind, value, flip }) => {
    const angle = kind === "angle" ? value : 0;
    if (angle < 0 || angle > 180) conflict(mates);
    const reverse = (kind === "flush" || kind === "offset" || angle === 180) !== !!flip;
    return { base: base.axis, follower: reverse ? follower.axis.map(n => -n) : follower.axis,
      angle: angle === 180 ? 0 : angle * radians };
  });
  const coaxial = mates.filter(m => m.kind === "coaxial");
  for (const other of coaxial.slice(1)) {
    const first = coaxial[0];
    if (norm(cross(first.base.axis, other.base.axis)) > epsilon) continue;
    const offset = side => project(add(other[side].origin, first[side].origin, -1), first[side].axis);
    const a = offset("base"), b = offset("follower");
    if (Math.abs(norm(a) - norm(b)) > epsilon) conflict(mates);
    if (norm(a) > epsilon) constraints.push({ base: direction(a), follower: direction(b), angle: 0 });
  }
  const { rotation, rotations } = orientation(pose, constraints, mates);
  let translation = [...pose.position];
  const rows = [];
  for (const { base, follower, kind, value } of mates) {
    if (kind === "angle" || kind === "align") continue;
    const target = add(base.origin, rotate(rotation, follower.origin), -1);
    const normals = kind === "coaxial" ? free([base.axis]) : [base.axis];
    for (const normal of normals) {
      const error = dot(normal, target) + (kind === "offset" ? value : 0) - dot(normal, translation);
      const residual = rows.reduce(project, normal);
      if (norm(residual) < epsilon) {
        if (Math.abs(error) > epsilon) conflict(mates);
        continue;
      }
      translation = add(translation, residual, error / dot(normal, residual));
      rows.push(direction(residual));
    }
  }
  return { pose: new Location(translation).mul(rotation), translations: free(rows), rotations,
    pivot: coaxial[0]?.base.origin ?? translation };
}
