import { Axis, Location } from "@classcad/smlibwasm";
import { localizedError } from "../shared/errors.js";
import { direction } from "./inspection.js";
import { bindTopology } from "./topology.js";
import { solveDatums } from "./mate-solver.js";

const driving = kind => kind === "revolute" || kind === "slider";
const key = (id, role) => JSON.stringify(["mate", id, role]);

function fail(mate, code, zh, en, details) {
  throw Object.assign(localizedError(zh, en, ": " + mate.id), {
    code, details: { field: "mates", mateId: mate.id, child: mate.child, ...details },
  });
}

export function editMate(feature, change) {
  const { mate, op } = change;
  const id = mate?.id ?? change.mateId;
  const mates = [...feature.inputs.mates ?? []];
  const index = mates.findIndex(m => m.id === id);
  if (feature.command !== "assembly.compose" || index < 0 && op !== "set_mate")
    fail({ id }, "MATE_MISSING", "找不到装配配合", "Assembly mate not found");
  if (op === "set_pose") {
    if (!driving(mates[index].kind))
      fail(mates[index], "MATE_NOT_DRIVEN", "请选择转动或滑动关节", "Select a revolute or slider joint");
    mates[index] = { ...mates[index], value: change.value };
  } else {
    for (const binding of Object.keys(feature.bindings)) {
      if ([key(id, "base"), key(id, "follower")].includes(JSON.parse(binding)[0])) delete feature.bindings[binding];
    }
    if (op === "remove_mate") mates.splice(index, 1);
    else mates[index < 0 ? mates.length : index] = mate;
  }
  feature.inputs = { ...feature.inputs, mates };
}

export function transformDatum(location, datum) {
  return { origin: [...location.mul(datum.origin)], axis: [...location.rotateVector(datum.axis)] };
}

function localDatum(context, member, mate, role) {
  const datum = mate[role];
  try {
    if (datum.face == null) return { origin: datum.origin, axis: direction(datum.axis) };
    const { ref } = member;
    const shapes = context.objects.get(ref);
    const path = key(mate.id, role);
    const item = Array.isArray(shapes) ? context.objects.members(ref).findIndex(o =>
      JSON.stringify(o.path) === JSON.stringify(datum.path)) : -1;
    const body = Array.isArray(shapes) ? shapes[item] : !datum.path && shapes;
    const object = item < 0 ? undefined : context.objects.members(ref)[item].uid;
    const outdated = Object.keys(context.bindings).some(k => {
      const [name, source, , index, uid] = JSON.parse(k);
      return name === path && index === datum.face && (ref !== source || (uid ?? undefined) !== object);
    });
    if (!body || outdated) throw new Error("MEMBER_CHANGED");
    const face = bindTopology(body, { ref, kind: "faces", index: datum.face }, context, path, object);
    const plane = ["flush", "offset"].includes(mate.kind);
    if (face.geomType === "plane" && mate.kind !== "coaxial")
      return { origin: [...face.center()], axis: [...face.normalAt()] };
    if (face.geomType === "cylinder" && !plane)
      return { origin: [...face.axis.origin], axis: [...face.axis.direction] };
    throw new Error("UNSUPPORTED_FACE");
  } catch (error) {
    fail(mate, "MATE_DATUM_INVALID", "配合基准已失效", "Invalid mate datum",
      { role, member: member.id, datum, reason: error.code ?? error.message, topology: error.details });
  }
}

export function checkLimits(mate, value) {
  const { limits } = mate;
  if (limits && (limits.min > limits.max || value < limits.min || value > limits.max))
    fail(mate, "JOINT_LIMIT", "关节位置超出限位", "Joint position outside limits", { value, limits });
}

export function travel(kind, base, delta) {
  return kind === "revolute" ? Location.about(new Axis(base.origin, base.axis), delta)
    : new Location(base.axis.map(v => v * delta));
}

function constrain(pose, mates) {
  const joint = mates.find(m => m.kind === "fixed" || driving(m.kind));
  if (!joint) return solveDatums(pose, mates);
  if (mates.length > 1) fail(joint, "MATE_CONFLICT", "关节与其他配合冲突", "Joint conflicts with other mates",
    { mateIds: mates.map(m => m.id) });
  const locked = { pose, translations: [], rotations: [] };
  if (joint.kind === "fixed") return locked;
  checkLimits(joint, joint.value);
  const { kind, base, value, limits } = joint;
  const axes = limits && limits.min === limits.max ? [] : [base.axis];
  return { pose: travel(kind, base, value).mul(pose), pivot: base.origin,
    translations: kind === "slider" ? axes : [], rotations: kind === "revolute" ? axes : [] };
}

export function solveAssembly(members, mates, context) {
  const slots = new Map(members.map(m => [m.id, m]));
  const initial = new Map(members.map(m => [m.id, new Location(m.translation, m.rotation)]));
  const ids = new Set(), inputs = Map.groupBy(mates, m => m.child);
  const resolved = [], done = new Map(), visiting = new Set();
  const attachments = new Set();
  function attached(id, parent) {
    const upstream = solve(parent);
    const key = JSON.stringify(["attachment", null, id, parent]);
    attachments.add(key);
    const { translation, rotation } = slots.get(parent);
    const rest = context.bindings[key] ??= { translation: translation ?? [0, 0, 0], rotation: rotation ?? [0, 0, 0] };
    const pose = upstream.pose.mul(new Location(rest.translation, rest.rotation).inverse()).mul(initial.get(id));
    return { pose, base: upstream.pose };
  }
  for (const m of mates) {
    if (ids.has(m.id) || !m.id.trim()) fail(m, "MATE_ID_INVALID", "配合标识无效或重复", "Invalid or duplicate mate ID");
    ids.add(m.id);
    if (!slots.has(m.child) || m.parent !== undefined && !slots.has(m.parent))
      fail(m, "MATE_MEMBER_MISSING", "找不到配合实例", "Mate member missing", { parent: m.parent });
  }
  function solve(id) {
    if (done.has(id)) return done.get(id);
    const group = inputs.get(id) ?? [];
    const first = group[0];
    if (visiting.has(id)) fail(first, "MATE_CYCLE", "配合形成闭环", "Cyclic mates", { members: [...visiting] });
    visiting.add(id);
    const parent = first?.parent;
    if (group.some(m => m.parent !== parent))
      fail(first, "MATE_MULTIPLE_PARENTS", "同一实例的配合需使用同一父实例", "Use one parent per member", { mateIds: group.map(m => m.id) });
    const seed = parent ? attached(id, parent) : { pose: initial.get(id) };
    const bound = group.map(m => ({ ...m,
      ...(m.base && { base: transformDatum(seed.base, localDatum(context, slots.get(parent), m, "base")) }),
      ...(m.follower && { follower: localDatum(context, slots.get(id), m, "follower") }) }));
    const result = constrain(seed.pose, bound);
    done.set(id, { ...result, parent, id });
    visiting.delete(id);
    for (const m of bound) resolved.push({ ...m,
      ...(m.follower && { follower: transformDatum(result.pose, m.follower) }) });
    return done.get(id);
  }
  const poses = members.map(m => {
    const { pose, parent, translations, rotations, pivot } = solve(m.id);
    const numbers = v => Array.from(v, n => n === 0 ? 0 : n);
    return { id: m.id, ...(parent && { parent }),
      translation: numbers(parent ? pose.position : m.translation ?? pose.position),
      rotation: numbers(parent ? pose.rotation : m.rotation ?? pose.rotation),
      translations, rotations, ...(pivot && { pivot }), dof: translations.length + rotations.length };
  });
  for (const key of Object.keys(context.bindings))
    if (JSON.parse(key)[0] === "attachment" && !attachments.has(key)) delete context.bindings[key];
  context.feature.kinematics = { poses, mates: resolved };
  return poses;
}
