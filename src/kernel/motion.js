import { scope } from "@classcad/smlibwasm";
import { localizedError } from "../shared/errors.js";
import { object, validate } from "../shared/cad-schema.js";
import { motionFields, motionRequired } from "../shared/relationships.js";
import { Assembly, measurePair } from "./assembly.js";
import { directMotion } from "./assembly-joints.js";
import { checkLimits, travel } from "./mates.js";

const prefix = (path, root) => path.length >= root.length && root.every((id, i) => path[i] === id);

function groups(state, owner, mateId) {
  const assembly = state.featureModel?.assembly;
  if (!assembly) {
    const joint = state.relationships?.find(r => r.id === mateId);
    if (owner || !joint || joint.kind === "assembly.fixed") return [];
    return [directMotion(joint, state.relationships)];
  }
  const instances = assembly.mates.filter(m => m.owner === (owner ?? assembly.root) && m.id === mateId &&
    (m.kind === "revolute" || m.kind === "slider"));
  const children = Map.groupBy(assembly.mobility, m => JSON.stringify(m.parent));
  return instances.map(m => {
    const branches = [[...m.path, m.child]];
    for (const path of branches)
      for (const child of children.get(JSON.stringify(path)) ?? []) branches.push(child.path);
    const moved = new Set(assembly.instances.filter(i => i.partId && branches.some(b => prefix(i.path, b))).map(i => i.partId));
    return { ...m, moved };
  });
}

function pairsToCheck(parts, motion, pairs) {
  if (pairs) {
    for (const { from, to } of pairs) {
      if (!parts.has(from) || !parts.has(to) || motion.get(from) === motion.get(to))
        throw localizedError("请选择有相对运动的两个零件", "Choose two parts with relative motion", ": " + from + ", " + to);
    }
    return pairs;
  }
  const ids = [...parts.keys()];
  return ids.flatMap((from, i) => ids.slice(i + 1).filter(to => motion.get(from) !== motion.get(to)).map(to => ({ from, to })));
}

function critical(a, b) {
  if (!a || b.distance < a.distance || b.distance === a.distance && b.interferenceVolume > a.interferenceVolume) return b;
  return a;
}

export function inspectMotion(shape, state, args) {
  const request = Object.fromEntries(Object.keys(motionFields).filter(k => args[k] !== undefined).map(k => [k, args[k]]));
  validate(request, object(motionFields, motionRequired), "motion");
  const { owner, mateId, from, to, intervals, tolerance = 0.001 } = request;
  const drivers = groups(state, owner, mateId);
  const joint = drivers[0];
  if (!joint || !(shape instanceof Assembly))
    throw Object.assign(localizedError("找不到可运动的关节", "No movable joint", ": " + mateId), {
      code: "MATE_NOT_DRIVEN", details: { owner, mateId } });
  checkLimits(joint, from);
  checkLimits(joint, to);
  const parts = new Map(shape.parts.map(p => [p.id, p.shape]));
  const motion = new Map(drivers.flatMap(g => [...g.moved].map(id => [id, g])));
  const pairs = pairsToCheck(parts, motion, request.pairs);
  if (!pairs.length) throw localizedError("没有相对运动的零件", "No relative motion between parts");
  const samples = [], worst = [];
  let minimum, firstConflict;
  for (let i = 0; i <= intervals; i++) {
    const value = i === intervals ? to : from + (to - from) * i / intervals;
    const result = scope(() => {
      const locations = new Map(drivers.map(g => [g, travel(g.kind, g.base, value - g.value)]));
      const posed = new Map();
      function part(id) {
        if (!motion.has(id)) return parts.get(id);
        if (!posed.has(id)) posed.set(id, parts.get(id).moved(locations.get(motion.get(id))));
        return posed.get(id);
      }
      let sample;
      for (const [j, pair] of pairs.entries()) {
        const item = { ...pair, value, ...measurePair(part(pair.from), part(pair.to), tolerance) };
        worst[j] = critical(worst[j], item);
        sample = critical(sample, item);
      }
      return sample;
    });
    samples.push(result);
    minimum = critical(minimum, result);
    if (result.relation === "interference") firstConflict ??= result;
  }
  return { owner: joint.owner, mateId, kind: joint.kind, from, to, intervals, tolerance,
    unit: joint.kind === "revolute" ? "deg" : "mm", distanceUnit: "mm", volumeUnit: "mm3",
    moved: [...motion.keys()], sampled: true, minimum, conflict: !!firstConflict, firstConflict, pairs: worst, samples };
}
