import * as cad from "@classcad/smlibwasm";
import { effectiveDimensions, isDrill, layouts } from "../shared/feature-dimensions.js";
import { localizedError } from "../shared/errors.js";
import { matchMembers } from "./engineering.js";

const generators = {
  grid: a => cad.GridLocations(a.xSpacing, a.ySpacing, a.xCount, a.yCount),
  polar: a => cad.PolarLocations(a.radius, a.count),
  hex: a => cad.HexLocations(a.spacing, a.xCount, a.yCount),
  locations: a => new cad.Locations(...a.points),
};

function members(args, context) {
  const { feature, overrides } = context;
  const layout = layouts.get(feature.command);
  const drill = isDrill(feature.command);
  const locations = generators[layout](args);
  const keys = locations.map((_, i) => {
    if (layout === "locations") return JSON.stringify(feature.inputs.points[i]);
    if (layout === "polar") return JSON.stringify(["Part", i]);
    return JSON.stringify([i % args.xCount, Math.floor(i / args.xCount)]);
  });
  const items = matchMembers(feature.uid + (drill ? ":hole" : ""), drill ? feature.instances : feature.outputs, keys, []);
  for (const { instance, field } of overrides) {
    if (!instance) continue;
    const member = items.find(item => item.uid === instance);
    if (member && keys.indexOf(member.key) === keys.lastIndexOf(member.key)) continue;
    throw Object.assign(localizedError("局部尺寸对应的实例已移除或位置重复，请先恢复继承",
      "Overridden instance missing or duplicated. Restore inheritance first"), {
      code: "INSTANCE_MISSING", details: { instance, field, available: items.map(item => item.uid) },
    });
  }
  if (drill) feature.instances = items;
  else feature.outputs = items;
  return locations.map((location, index) => {
    const member = items[index];
    member.position = [...location.position];
    return { location, member, patch: effectiveDimensions(context, member.uid) };
  });
}

export function pattern(args, context) {
  const seeds = new Map();
  return members(args, context).map(({ location, patch }) => {
    if (!Object.keys(patch).length) return location.mul(args.body);
    const key = JSON.stringify(patch);
    if (!seeds.has(key)) seeds.set(key, context.rebuildSeed(patch));
    return location.mul(seeds.get(key));
  });
}

function holeError(message, reason, details) {
  throw Object.assign(localizedError(message, reason), { code: "INVALID_HOLE", details });
}

function cutter(inputs, thickness, span) {
  const { diameter, depth, boreDiameter, boreDepth, sinkDiameter, angle } = inputs;
  const radius = diameter / 2;
  const length = depth ?? span;
  if (!(diameter > 0) || !(length > 0) || depth != null && depth >= thickness - 1e-7)
    holeError("孔径或盲孔深度无效", "Invalid diameter or blind hole depth", { field: diameter > 0 ? "depth" : "diameter", diameter, depth, thickness });
  const bore = boreDiameter != null || boreDepth != null;
  const sink = sinkDiameter != null || angle != null;
  const limit = Math.min(thickness, length);
  if (bore) {
    if (sink || !(boreDiameter > diameter && boreDepth > 0 && boreDepth < limit))
      holeError("柱形沉孔尺寸无效", "Invalid counterbore dimensions", { field: boreDiameter > diameter ? "boreDepth" : "boreDiameter", boreDiameter, boreDepth, diameter, limit });
    return cad.CounterBoreHole(radius, boreDiameter / 2, boreDepth, length);
  }
  if (sink) {
    const h = (sinkDiameter - diameter) / (2 * Math.tan(angle * Math.PI / 360));
    if (!(sinkDiameter > diameter && angle > 0 && angle < 180 && h < limit))
      holeError("锥形沉孔尺寸无效", "Invalid countersink dimensions", { field: sinkDiameter > diameter ? "angle" : "sinkDiameter", sinkDiameter, diameter, angle, limit });
    return cad.CounterSinkHole(radius, sinkDiameter / 2, length, angle);
  }
  return cad.Hole(radius, length);
}

export function drill(args, context) {
  const { body, face, plane } = args;
  if (face && (plane || face.geomType !== "plane" || !body.faces().some(f => f.equals(face))))
    holeError("请选择目标实体的一个平面或指定基准面", "Select one planar face on the body or a datum plane");
  const basis = face?.plane ?? plane ?? new cad.Plane([0, 0, body.bbox().max.z], [1, 0, 0], [0, 0, 1]);
  const direction = [...basis.zDir].map(v => -v);
  if (context.trace) context.trace.get(context.feature.id).placement = {
    origin: [...basis.origin], xDir: [...basis.xDir], yDir: [...basis.yDir], direction,
  };
  const sites = layouts.has(context.feature.command) ? members(args, context) :
    [{ location: cad.Pos(0, 0, 0), patch: {} }];
  const tools = sites.map(({ location, member, patch }) => {
    const inputs = { ...args, ...patch };
    const [u, v, w] = location.position;
    const start = basis.location.mul([u + (inputs.x ?? 0), v + (inputs.y ?? 0), w]);
    const hits = body.raycast(start, direction);
    const inside = !face && hits[0]?.distance > 1e-7 && hits[0].normal.dot(direction) > 1e-7;
    const entry = inside ? body.raycast(start, basis.zDir)[0] : hits[0];
    const exit = hits[inside ? 0 : 1];
    if (!entry || !exit || entry.normal.dot(direction) >= -1e-7 || face && !entry.face.equals(face))
      holeError("孔中心未落在目标表面", "Hole center misses the target surface", { start: [...start], instance: member?.uid });
    const offset = inside ? -entry.distance : entry.distance;
    const thickness = exit.distance - offset;
    const span = hits.at(-1).distance - offset + 1;
    const frame = new cad.Plane(entry.point, basis.xDir, basis.zDir);
    if (member) member.position = [...entry.point];
    try { return cutter(inputs, thickness, span).on(frame); }
    catch (error) {
      if (member && error.code === "INVALID_HOLE") error.details.instance = member.uid;
      throw error;
    }
  });
  const result = body.cut(tools);
  const faces = result.faces();
  for (const [i, tool] of tools.entries()) {
    if (!faces.derivedFrom(tool).some(f => f.geomType === "cylinder"))
      holeError("未生成独立孔壁", "No distinct hole wall", { instance: sites[i].member?.uid });
  }
  if (context.trace) context.trace.get(context.feature.id).tools = tools;
  return result;
}
