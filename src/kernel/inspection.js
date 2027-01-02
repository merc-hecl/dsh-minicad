import { localizedError } from "../shared/errors.js";
import { activeTopology } from "../shared/design.js";
import { Assembly, inspectFit } from "./assembly.js";
import { solidNames, entityInfo } from "./naming.js";
import { colorHex } from "./colors.js";
import {
  defaultIdFormats,
  geometryLabel,
  geometryReference,
} from "../shared/geometry-ids.js";
import * as cad from "@classcad/smlibwasm";
import { createHash } from "node:crypto";
import {
  validate,
  measurementsSchema,
  checksSchema,
  reference as querySelectorSchema,
  edgeParameters as edgeParametersSchema,
} from "../shared/cad-schema.js";

import { nearestPair, farthestPair } from "./distances.js";

const vector = (v) => [v.x, v.y, v.z];

export function inspectSheetMetal(shape, { part, kFactor }) {
  if (shape instanceof Assembly) {
    if (!part) throw localizedError("请选择要展开的装配零件", "select the assembly part to unfold");
    shape = shape.part(part).shape;
  } else if (part !== undefined) {
    throw localizedError("零件 ID 仅用于装配模型", "part ID is only used for assemblies");
  }
  return cad.scope(() => {
    if (shape.solids().length !== 1)
      throw localizedError("展开需要单个钣金实体", "unfolding requires a single sheet metal solid");
    const pattern = cad.flatPattern(shape, { kFactor });
    const [length, width] = vector(pattern.size);
    return {
      unit: "mm",
      angleUnit: "deg",
      blank: { length, width, thickness: pattern.thickness,
        cutoutCount: pattern.outline.faces().reduce((count, face) => count + face.innerWires().length, 0) },
      bends: pattern.bends.map(bend => ({
        angle: bend.angle,
        radius: bend.radius,
        length: bend.length,
        kFactor: bend.kFactor,
        allowance: bend.allowance,
        direction: bend.direction,
        line: bend.line && { start: vector(bend.line.pointAt(0)), end: vector(bend.line.pointAt(1)) },
      })),
    };
  });
}

export function topologyItems(shape, kind) {
  if (shape instanceof Assembly) return new cad.ShapeList(...shape.parts.flatMap(p => [...topologyItems(p.shape, kind)]));
  if (kind === "solids" && !shape.solids) return new cad.ShapeList();
  const items = shape[kind]();
  if (kind === "solids") {
    const names = solidNames(shape);
    items.forEach((solid, i) => { solid.name = names[i]; });
  }
  if (kind !== "edges") return items;
  return items.union(shape.edges({ seams: true }));
}
export function direction(input) {
  const length = Math.hypot(...input);
  if (!Number.isFinite(length) || length < 1e-12)
    throw localizedError("方向向量不能为零", "direction must be nonzero");
  return input.map((n) => n / length);
}
export const modelScope = (projectId, modelFile) =>
  createHash("sha256")
    .update(`${projectId}\0${modelFile}`)
    .digest("hex")
    .slice(0, 24);
const round = (n) => Math.round(n * 1e6) / 1e6;
const topologyCache = new WeakMap();
function topology(shape) {
  if (topologyCache.has(shape)) return topologyCache.get(shape);
  const signature = JSON.stringify([
    shape.solids?.().length ?? 0,
    shape
      .faces()
      .map((f) => [
        f.geomType,
        ...(f.geomType === "plane" ? vector(f.normalAt()).map(round) : []),
      ]),
    shape
      .edges()
      .map((e) => [
        e.geomType,
        ...(e.geomType === "line" ? vector(e.direction).map(round) : []),
      ]),
  ]);
  const hash = createHash("sha256").update(signature).digest("hex");
  topologyCache.set(shape, hash);
  return hash;
}
function parseReference(id, kind, scope, revision) {
  const match = /^m([a-f0-9]{24}):v(\d+):(faces|edges|solids|vertices):(\d+)$/.exec(id);
  if (
    !match ||
    match[1] !== scope ||
    Number(match[2]) !== revision ||
    (kind && match[3] !== kind)
  )
    throw referenceError(id, kind, "STALE_GEOMETRY_REFERENCE",
      "几何引用已过期或属于其他模型，或几何类型不符，请重新查询",
      "stale or foreign geometry reference, or mismatched geometry kind; query again");
  return { kind: match[3], index: Number(match[4]) };
}
function referenceError(reference, kind, code, zh, en, details = {}) {
  return Object.assign(localizedError(zh, en), { code, details: { reference, kind, ...details } });
}
export function bindReference(id, kind, shape, scope, revision) {
  const parsed = parseReference(id, kind, scope, revision);
  if (!shape || !topologyItems(shape, parsed.kind)[parsed.index])
    throw referenceError(id, parsed.kind, "GEOMETRY_REFERENCE_MISSING",
      "几何引用不存在，请重新查询", "geometry reference does not exist; query again");
  return { $ref: { ...parsed, id, topology: topology(shape) } };
}

function selectionCandidates(shape, kind, matches) {
  const all = shape instanceof Assembly ? topologyItems(shape, kind) : null;
  return matches.slice(0, 8).map(item => {
    const owner = all && owningPart(shape, kind, all.findIndex(candidate => candidate.equals(item)));
    return { ...describeGeometry(item, kind), ...(owner ? { part: owner.id, partName: owner.name } : {}) };
  });
}

function requireSingleSelection(shape, kind, selector, matches) {
  if (matches.length === 1) return;
  if (!matches.length)
    throw Object.assign(localizedError("没有找到匹配的几何，请重新查询", "no matching geometry; query with a broader selector"),
      { code: "GEOMETRY_SELECTION_EMPTY", details: { kind, selector, matchCount: 0 } });
  throw Object.assign(localizedError("几何选择不唯一，请缩小查询范围", "ambiguous geometry selection; narrow the selector or query for exact IDs"),
    { code: "GEOMETRY_SELECTION_AMBIGUOUS", details: { kind, selector, matchCount: matches.length,
      candidates: selectionCandidates(shape, kind, matches) } });
}

export function selectOne(shape, kind, selector, base, items) {
  const matches = select(shape, kind, selector, base, items);
  requireSingleSelection(shape, kind, selector, matches);
  return matches[0];
}

export function select(part, kind, selector = {}, base = part, items, allowEmpty = false) {
  let list = items || topologyItems(part, kind);
  if (Array.isArray(selector)) {
    let found = new cad.ShapeList();
    for (const item of selector)
      found = found.union(select(part, kind, item, base, list));
    return found;
  }
  if (typeof selector === "string")
    throw localizedError(
      "请使用当前模型的查询引用", "resolve query references before editing",
    );
  if (selector.$ref) {
    const ref = selector.$ref;
    if (!base || kind !== ref.kind || topology(base) !== ref.topology)
      throw referenceError(ref.id, kind, "STALE_GEOMETRY_REFERENCE",
        "模型拓扑已变化，请重新查询", "model topology changed; query again");
    if ((kind === "solids" || kind === "vertices") && part === base)
      return new cad.ShapeList(list[ref.index]);
    const original = topologyItems(base, kind)[ref.index];
    if (!original)
      throw referenceError(ref.id, kind, "GEOMETRY_REFERENCE_MISSING",
        "几何引用不存在，请重新查询", "geometry reference does not exist; query again");
    list =
      kind === "solids"
        ? list.filter(
            (solid) =>
              solid.equals(original) ||
              solid.faces().derivedFrom(original).length > 0,
          )
        : list
            .filter((item) => item.equals(original))
            .union(list.derivedFrom(original));
    if (!list.length)
      throw referenceError(ref.id, kind, "GEOMETRY_REFERENCE_REMOVED",
        "几何引用已被移除，请重新查询", "geometry reference removed by an earlier operation; review the batch");
    if (list.length > 1)
      throw referenceError(ref.id, kind, "GEOMETRY_REFERENCE_SPLIT",
        "几何引用已被拆分，请缩小选择范围", "geometry reference split by an earlier operation; review the batch or narrow the selector",
        { matchCount: list.length, candidates: selectionCandidates(part, kind, list) });
    return list;
  }
  if (selector.part) {
    const owner = part instanceof Assembly ? part.part(selector.part).shape : part;
    if (!(part instanceof Assembly) && owner.name !== selector.part) throw localizedError("零件不存在", "unknown part");
    if (part instanceof Assembly && kind === "solids") {
      const start = part.parts.slice(0, part.parts.findIndex(p => p.id === selector.part)).reduce((n, p) => n + p.shape.solids().length, 0);
      list = list.slice(start, start + owner.solids().length);
    } else {
      const owned = topologyItems(owner, kind);
      list = list.filter(item => owned.some(candidate => candidate.equals(item)));
    }
  }
  if (selector.name) list = list.filter((item) => item.name === selector.name);
  if (selector.geomType) list = list.ofType(selector.geomType);
  if (selector.radius !== undefined) list = list.filter(item =>
    ["circle", "cylinder", "sphere", "torus", "cone"].includes(item.geomType) &&
    Math.abs(item.radius - selector.radius) <= (selector.tolerance ?? 1e-6));
  if (selector.axisDirection) {
    const wanted = direction(selector.axisDirection);
    list = list.filter(item => {
      const axis = naturalAxis(item);
      return axis && Math.abs(Math.abs(axis.direction.reduce((sum, v, i) => sum + v * wanted[i], 0)) - 1) < 1e-6;
    });
  }
  if (selector.through !== undefined || selector.closedWall !== undefined) list = list.filter(item => {
    const hole = cylindricalHole(part, item);
    return hole && (selector.through === undefined || hole.through === selector.through) &&
      (selector.closedWall === undefined || hole.closedWall === selector.closedWall);
  });
  if (selector.parallelTo) {
    direction(selector.parallelTo);
    list = list.parallelTo(new cad.Axis([0, 0, 0], selector.parallelTo));
  }
  if (selector.facing) {
    direction(selector.facing);
    list = list.facing(selector.facing);
  }
  if (selector.position) list = list[selector.position]();
  if (selector.nearest)
    list = list.minBy(
      (item) =>
        Math.hypot(
          ...vector(item.center()).map((v, i) => v - selector.nearest[i]),
        ),
      1e-7,
    );
  if (selector.one || (!list.length && !allowEmpty)) requireSingleSelection(part, kind, selector, list);
  return list;
}
export function queryShape(
  shape,
  revision,
  kind = "faces",
  selector = {},
  scope,
  idFormats = defaultIdFormats,
  edgeParameters,
) {
  if (!["faces", "edges", "solids", "holes", "vertices"].includes(kind))
    throw localizedError("不支持的几何查询类型", "unsupported query kind");
  validate(selector, querySelectorSchema, "selector");
  if (edgeParameters !== undefined) {
    validate(edgeParameters, edgeParametersSchema, "edgeParameters");
    if (kind !== "edges") throw localizedError("曲线取点需查询边", "edgeParameters requires an edges query");
  }
  const topologyKind = kind === "holes" ? "faces" : kind;
  const all = topologyItems(shape, topologyKind);
  const items = kind === "holes" ? all.filter(item => cylindricalHole(shape, item)) : all;
  const resolved = typeof selector === "string" ? bindReference(selector, topologyKind, shape, scope, revision) : selector;
  const entities = entityInfo(shape);
  return select(shape, topologyKind, resolved, shape, items, kind === "holes").map((item) => {
    const index = all.findIndex((candidate) => candidate.equals(item));
    const owner = owningPart(shape, topologyKind, index);
    const entity = entities.find(entity => topologyKind === "solids" ? entity.index === index : entity[topologyKind]?.includes(index));
    return { ...describeItem(item, index, topologyKind, scope, revision, idFormats),
      ...appearance(shape, item, topologyKind, owner),
      ...(entity ? { entityName: entity.name } : {}),
      ...(owner ? { part: owner.id, partName: owner.name } : {}),
      ...(edgeParameters ? { samples: edgeParameters.map(t => ({ t, point: vector(item.pointAt(t)) })) } : {}),
      ...(kind === "holes" || kind === "faces" && typeof selector === "string" && item.geomType === "cylinder"
        ? { hole: cylindricalHole(shape, item) } : {}) };
  });
}
function appearance(shape, item, kind, owner) {
  if (!["faces", "solids"].includes(kind)) return {};
  const color = colorHex(item.color);
  return { color, effectiveColor: color || colorHex((owner?.shape || shape).color) };
}
function owningPart(shape, kind, index) {
  if (!(shape instanceof Assembly)) return null;
  let start = 0;
  for (const part of shape.parts) {
    const count = topologyItems(part.shape, kind).length;
    if (index >= start && index < start + count) return part;
    start += count;
  }
  return null;
}
export function describeReference(
  shape,
  id,
  scope,
  revision,
  idFormats = defaultIdFormats,
) {
  const { kind, index } = bindReference(id, null, shape, scope, revision).$ref;
  const owner = owningPart(shape, kind, index);
  const entity = entityInfo(shape).find(entity => kind === "solids" ? entity.index === index : entity[kind]?.includes(index));
  return {
    kind,
    geometry: { ...describeItem(
      topologyItems(shape, kind)[index],
      index,
      kind,
      scope,
      revision,
      idFormats,
    ), ...appearance(shape, topologyItems(shape, kind)[index], kind, owner),
      ...(entity ? { entityName: entity.name } : {}), ...(owner ? { part: owner.id, partName: owner.name } : {}) },
  };
}
function describeItem(item, index, kind, scope, revision, idFormats) {
  return {
    id: geometryReference(scope, revision, kind, index),
    ...(kind !== "solids"
      ? { displayId: kind === "vertices" ? `V-${index + 1}` : geometryLabel(kind, index, idFormats) }
      : {}),
    ...describeGeometry(item, kind),
  };
}
function describeGeometry(item, kind) {
  const box = item.bbox();
  const result = {
    type: kind === "vertices" ? "vertex" : item.geomType || "solid",
    name: item.name || null,
    center: vector(item.center()),
    centerMeaning: kind === "vertices" ? "point" : kind === "faces" ? "area_centroid" : kind === "edges" ? "arc_length_midpoint" : "volume_centroid",
    bounds: { min: vector(box.min), max: vector(box.max) },
  };
  if (kind === "faces") {
    result.area = item.area;
    if (item.geomType === "plane") result.normal = vector(item.normalAt());
  }
  if (kind === "vertices") result.point = vector(item.point);
  if (kind === "edges") Object.assign(result, {
    length: item.length, start: vector(item.start), end: vector(item.end), isClosed: item.isClosed,
  });
  if (kind === "solids") result.volume = item.volume;
  if (["circle", "cylinder", "sphere", "torus", "cone"].includes(item.geomType))
    result.radius = item.radius;
  const axis = naturalAxis(item);
  if (axis) result.axis = axis;
  if (["circle", "sphere", "cylinder"].includes(item.geomType))
    result.geometricCenter = naturalCenter(item);
  return result;
}
function naturalAxis(item) {
  if (item instanceof cad.Face && ["cylinder", "cone", "torus", "revolution"].includes(item.geomType))
    return { origin: vector(item.axis.origin), direction: direction(vector(item.axis.direction)) };
  if (item instanceof cad.Edge && item.geomType === "circle")
    return { origin: vector(item.arcCenter), direction: direction(vector(item.normal)) };
  if (item instanceof cad.Edge && item.geomType === "line")
    return { origin: vector(item.start), direction: direction(vector(item.direction)) };
  return null;
}
function naturalCenter(item) {
  if (item instanceof cad.Edge && item.geomType === "circle") return vector(item.arcCenter);
  if (item instanceof cad.Face && item.geomType === "sphere") return vector(item.axis.origin);
  if (item instanceof cad.Face && item.geomType === "cylinder") {
    const { origin, direction: unit } = naturalAxis(item), projections = item.vertices().map(point =>
      vector(point).reduce((sum, v, i) => sum + (v - origin[i]) * unit[i], 0));
    const midpoint = (Math.min(...projections) + Math.max(...projections)) / 2;
    return origin.map((v, i) => v + midpoint * unit[i]);
  }
  throw localizedError("中心测量需使用圆边、球面、圆柱面或显式点", "center measurement requires a circle, sphere, cylinder or explicit point");
}
const boreCache = new WeakMap();
export function cylindricalHole(shape, face) {
  if (shape instanceof Assembly) {
    const owner = shape.parts.find(p => p.shape.faces().some(candidate => candidate.equals(face)));
    return owner ? cylindricalHole(owner.shape, face) : null;
  }
  if (!(shape instanceof cad.Part) || !(face instanceof cad.Face) || face.geomType !== "cylinder") return null;
  let entries = boreCache.get(shape);
  if (!entries) { entries = []; boreCache.set(shape, entries); }
  const cached = entries.find(entry => entry.face.equals(face));
  if (cached) return cached.result;
  const result = inspectCylindricalHole(shape, face);
  entries.push({ face, result });
  return result;
}
function inspectCylindricalHole(shape, face) {
  const { origin, direction: unit } = naturalAxis(face), point = vector(face.interiorPoint());
  const projection = point.reduce((sum, v, i) => sum + (v - origin[i]) * unit[i], 0);
  const radial = point.map((v, i) => v - origin[i] - projection * unit[i]);
  if (vector(face.normalAt(point)).reduce((sum, v, i) => sum + v * radial[i], 0) >= 0) return null;
  const center = naturalCenter(face), span = face.vertices().map(vertex =>
    vector(vertex).reduce((sum, v, i) => sum + v * unit[i], 0));
  const axialSpan = Math.max(...span) - Math.min(...span);
  const closedWall = Math.abs(face.area - 2 * Math.PI * face.radius * axialSpan) <= Math.max(1e-5, face.area * 1e-6);
  const extent = Math.hypot(...vector(shape.bbox().size)) * 2 + 1;
  const start = center.map((v, i) => v - extent * unit[i]);
  let through = false;
  const clearanceTolerance = Math.max(1e-5, face.radius * 1e-6);
  if (closedWall && shape.raycast(start, unit).length === 0 && face.radius > clearanceTolerance) {
    const axis = cad.Line(start, center.map((v, i) => v + extent * unit[i]));
    try {
      const clearance = shape.distanceTo(axis);
      if (!Number.isFinite(clearance)) throw localizedError("孔轴距离计算失败", "Failed to measure bore clearance");
      through = clearance >= face.radius - clearanceTolerance;
    } finally { axis.dispose(); }
  }
  return { diameter: face.radius * 2, axis: { origin, direction: unit }, center, axialSpan,
    closedWall, through, clearanceTolerance, meaning: "cylindrical_bore_segment" };
}
function entity(shape, input, scope, revision) {
  const spec =
    typeof input === "string"
      ? {
          kind: parseReference(input, null, scope, revision).kind,
          selector: input,
        }
      : input;
  const selector =
    typeof spec.selector === "string"
      ? bindReference(spec.selector, spec.kind, shape, scope, revision)
      : spec.selector;
  return selectOne(shape, spec.kind, selector);
}
function solid(shape, target, scope, revision) {
  return target === undefined
    ? shape
    : entity(shape, { kind: "solids", selector: target }, scope, revision);
}
function orientation(shape, input, scope, revision) {
  if (input.direction) return direction(input.direction);
  const item = entity(shape, input, scope, revision);
  if (item instanceof cad.Face && item.geomType === "plane")
    return vector(item.normalAt());
  if (item instanceof cad.Edge && item.geomType === "line")
    return vector(item.direction);
  if (item instanceof cad.Edge && item.geomType === "circle")
    return vector(item.normal);
  if (["cylinder", "cone", "torus"].includes(item.geomType))
    return vector(item.axis.direction);
  throw localizedError(
    "夹角需使用平面、直线、旋转轴或方向向量", "angle requires planes, lines, axes or vectors",
  );
}
function thickness(shape, request) {
  if (shape instanceof Assembly) throw localizedError("测厚请指定零件实体 target", "thickness requires a target solid in an assembly");
  const unit = direction(request.direction),
    point = request.point;
  if (shape.classify(point)[0] === "outside")
    throw localizedError(
      "测厚点必须位于实体内或表面", "thickness point must be in or on the solid",
    );
  const box = shape.bbox(),
    extent =
      Math.hypot(...vector(box.size)) * 2 +
      Math.hypot(...point.map((v, i) => v - vector(shape.center())[i])) +
      1;
  const start = point.map((v, i) => v - extent * unit[i]);
  const hits = shape.raycast(start, unit);
  const tolerance = Math.max(1e-7, extent * 1e-9);
  for (let i = 0; i < hits.length - 1; i++) {
    const a = hits[i],
      b = hits[i + 1];
    if (extent < a.distance - tolerance || extent > b.distance + tolerance)
      continue;
    const mid = vector(a.point).map((v, j) => (v + vector(b.point)[j]) / 2);
    if (shape.classify(mid)[0] !== "inside") continue;
    return {
      value: b.distance - a.distance,
      unit: "mm",
      entry: vector(a.point),
      exit: vector(b.point),
      direction: unit,
      method: "local_material_segment",
    };
  }
  throw localizedError(
    "方向与表面相切或未找到有效壁厚", "tangent direction or no material segment",
  );
}
export function measureShape(shape, requests, scope, revision, featureModel) {
  validate(requests, measurementsSchema, "measurements");
  const minimumPairs = new Map(), maximumPairs = new Map();
  function distancePair(request) {
    const maximum = request.kind === "max_distance";
    const pairs = maximum ? maximumPairs : minimumPairs;
    const key = JSON.stringify([request.from, request.to]);
    if (!pairs.has(key)) {
      const endpoint = input => input.point || entity(shape, input, scope, revision);
      const a = endpoint(request.from), b = endpoint(request.to);
      const pair = maximum ? farthestPair(a, b) : nearestPair(a, b);
      pairs.set(key, maximum ? pair : { ...pair, projections: Object.fromEntries(
        ["x", "y", "z"].map((axis, i) => [axis, Math.abs(pair.point[i] - pair.otherPoint[i])]),
      ) });
    }
    return pairs.get(key);
  }
  function measure(request) {
    let value, unit;
    switch (request.kind) {
      case "region_area":
      case "region_length": {
        const { featureId, path = "selection" } = request;
        const feature = featureModel?.features.find(f => f.id === featureId);
        const trace = activeTopology(feature).find(t => t.path === path);
        const area = request.kind === "region_area";
        const value = area ? trace?.area : trace?.length;
        if (!trace?.indices.length || !Number.isFinite(value) || trace.indices.includes(-1))
          throw Object.assign(localizedError("区域引用不可用，请重新选择", "Region unavailable. Reselect geometry"),
            { code: "TOPOLOGY_MISSING", details: { featureId, path } });
        return { kind: request.kind, value, unit: area ? "mm2" : "mm", count: trace.indices.length,
          topology: feature.uid + ":" + path };
      }
      case "count": {
        const topologyKind = request.entityKind === "holes" ? "faces" : request.entityKind;
        const all = topologyItems(shape, topologyKind);
        const items = request.entityKind === "holes" ? all.filter(item => cylindricalHole(shape, item)) : all;
        value = select(shape, topologyKind, request.selector || {}, shape, items, true).length;
        unit = "count";
        break;
      }
      case "center_distance": {
        const center = input => input.point || naturalCenter(entity(shape, input, scope, revision));
        value = Math.hypot(...center(request.from).map((v, i) => v - center(request.to)[i]));
        unit = "mm";
        break;
      }
      case "axis_distance": {
        const a = naturalAxis(entity(shape, request.from, scope, revision)), b = naturalAxis(entity(shape, request.to, scope, revision));
        if (!a || !b) throw localizedError("轴距测量需使用圆柱面、圆边或直线", "axis distance requires cylinders, circles or lines");
        const u = a.direction, v = b.direction, w = b.origin.map((n, i) => n - a.origin[i]);
        const cross = [u[1]*v[2]-u[2]*v[1], u[2]*v[0]-u[0]*v[2], u[0]*v[1]-u[1]*v[0]], length = Math.hypot(...cross);
        value = length > 1e-10 ? Math.abs(w.reduce((sum, n, i) => sum + n * cross[i], 0)) / length
          : Math.sqrt(Math.max(0, w.reduce((sum, n) => sum + n*n, 0) - w.reduce((sum, n, i) => sum + n*u[i], 0) ** 2));
        unit = "mm";
        break;
      }
      case "coordinate": {
        const item = entity(shape, request.entity, scope, revision);
        if (request.at && request.at !== "center") {
          const bound = request.at === "bbox_center" ? "center" : request.at;
          return { kind: request.kind, axis: request.axis, at: request.at, value: item.bbox()[bound][request.axis], unit: "mm" };
        }
        value = naturalCenter(item)[["x", "y", "z"].indexOf(request.axis)];
        unit = "mm";
        break;
      }
      case "span":
        value = vector(entity(shape, request.entity, scope, revision).bbox().size)[["x", "y", "z"].indexOf(request.axis)];
        unit = "mm";
        break;
      case "distance":
      case "max_distance":
      case "projected_distance": {
        const pair = distancePair(request);
        const projected = request.kind === "projected_distance";
        value = projected ? pair.projections[request.axis] : pair.value;
        if (!Number.isFinite(value)) throw localizedError("当前几何不支持此测量", "unsupported measurement");
        return { kind: request.kind, ...pair, value, unit: "mm", ...(projected ? { axis: request.axis } : {}) };
      }
      case "angle": {
        const a = orientation(shape, request.from, scope, revision),
          b = orientation(shape, request.to, scope, revision);
        value =
          (Math.acos(
            Math.max(
              -1,
              Math.min(
                1,
                a.reduce((sum, v, i) => sum + v * b[i], 0),
              ),
            ),
          ) *
            180) /
          Math.PI;
        unit = "deg";
        break;
      }
      case "thickness":
        return {
          kind: request.kind,
          ...thickness(solid(shape, request.target, scope, revision), request),
        };
      case "size":
        value = vector(
          solid(shape, request.target, scope, revision).bbox().size,
        )[["x", "y", "z"].indexOf(request.axis)];
        unit = "mm";
        break;
      case "clearance":
      case "interference_volume": {
        const [fit] = inspectFit(shape, [request]);
        const gap = request.kind === "clearance";
        return { kind: request.kind, value: gap ? fit.distance : fit.interferenceVolume, unit: gap ? "mm" : "mm3",
          relation: fit.relation };
      }
      case "volume":
        value = solid(shape, request.target, scope, revision).volume;
        unit = "mm3";
        break;
      case "area":
        value = (
          request.entity
            ? entity(shape, request.entity, scope, revision)
            : shape
        ).area;
        unit = "mm2";
        break;
      default: {
        const item = entity(shape, request.entity, scope, revision);
        value =
          request.kind === "length"
            ? item.length
            : item.radius * (request.kind === "diameter" ? 2 : 1);
        unit = "mm";
      }
    }
    if (!Number.isFinite(value))
      throw localizedError(
        "当前几何不支持此测量", "unsupported measurement", `: ${request.kind}`,
      );
    return { kind: request.kind, value, unit };
  }
  return requests.map((request, measurementIndex) => {
    try {
      return measure(request);
    } catch (error) {
      error.details = { ...error.details, measurementIndex, measurementKind: request.kind };
      throw error;
    }
  });
}
export function checkShape(shape, checks, scope, revision, featureModel) {
  validate(checks, checksSchema, "checks");
  const measured = measureShape(
    shape,
    checks.map((check) => check.measurement),
    scope,
    revision,
    featureModel,
  );
  const results = checks.map((check, i) => {
    const { value, unit } = measured[i];
    const min =
      check.min ??
      (check.expected === undefined
        ? -Infinity
        : check.expected - (check.tolerance ?? 1e-6));
    const max =
      check.max ??
      (check.expected === undefined
        ? Infinity
        : check.expected + (check.tolerance ?? 1e-6));
    if (min > max)
      throw localizedError("检查下限不能大于上限", "invalid check range");
    return {
      ...measured[i],
      ...(check.name ? { name: check.name } : {}),
      ...(check.basis ? { basis: check.basis } : {}),
      measurement: check.measurement,
      ...(check.expected !== undefined ? { expected: check.expected, tolerance: check.tolerance ?? 1e-6 } : {}),
      index: i,
      min: Number.isFinite(min) ? min : null,
      max: Number.isFinite(max) ? max : null,
      unit,
      passed: value >= min && value <= max,
    };
  });
  return { passed: results.every((item) => item.passed), results };
}
