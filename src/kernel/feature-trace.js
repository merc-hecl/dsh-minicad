import * as cad from "@classcad/smlibwasm";
import { designObjects } from "../shared/design.js";
import { localizedError } from "../shared/errors.js";
import { bindReference, topologyItems } from "./inspection.js";
import { editFeatures } from "./features.js";
import { lookup } from "./commands.js";

const copies = new Set(["part.translate", "part.rotate", "part.scale", "part.mirror",
  "part.polar", "part.locations", "part.grid", "part.hex"]);
const patterns = new Set(["part.polar", "part.locations", "part.grid", "part.hex"]);
const bools = new Set(["part.cut", "part.fuse", "part.intersect", "part.merge"]);

function replayMatches(original, candidates) {
  const near = (x, y) => Math.abs(x - y) < 1e-6 * Math.max(1, Math.abs(x), Math.abs(y));
  const signature = x => [x.area ?? x.length, ...x.center(), ...x.bbox().size];
  const values = signature(original);
  return candidates.filter(candidate => candidate.geomType === original.geomType &&
    signature(candidate).every((n, i) => near(n, values[i])));
}

function inputs(feature) {
  const refs = new Set();
  function visit(value) {
    if (Array.isArray(value)) return value.forEach(visit);
    if (typeof value === "string" && value.startsWith("@")) refs.add(value.slice(1));
    if (value?.ref) refs.add(value.ref);
  }
  for (const name of ["body", "bodies", "profile", "tool"]) visit(feature.inputs[name]);
  return [...refs];
}

function tracePath(features, objects, item) {
  const picked = new cad.ShapeList(item);
  const matched = new Set();
  for (const feature of features) {
    const parts = [objects.get(feature.id)].flat().filter(s => s instanceof cad.Part);
    if (parts.length && picked.derivedFrom(parts).length) matched.add(feature.id);
  }
  const roles = new Map();
  const ids = new Map(features.map(f => [f.id, f]));
  function include(id, role) {
    const f = ids.get(id);
    if (!f || roles.has(id)) return;
    roles.set(id, role);
    const parents = inputs(f);
    if (copies.has(f.command) || role === "input" && bools.has(f.command)) {
      for (const ref of parents) include(ref, "input");
    }
    for (const parent of parents)
      if (ids.get(parent)?.command.startsWith("sketch.")) include(parent, "profile");
  }
  for (const f of features) {
    if (!matched.has(f.id) || f.command === "select.colored" || f.command === "part.compound") continue;
    const prior = inputs(f).filter(id => matched.has(id));
    const base = typeof f.inputs.body === "string" ? f.inputs.body.slice(1) : f.inputs.body?.ref;
    if (!prior.length) include(f.id, "origin");
    else if (bools.has(f.command) && prior.some(id => id !== base))
      include(f.id, "operation");
  }
  return roles;
}

function originDetails(model, roles) {
  const parameters = new Map(model.parameters.map(p => [p.id, p]));
  const parameterIds = new Set();
  const features = [];
  for (const f of model.features) {
    const role = roles.get(f.id);
    if (!role || f.command === "select.colored") continue;
    const ids = new Set();
    function collect(value) {
      if (!value || typeof value !== "object" || value.ref) return;
      if (value.parameter) ids.add(value.parameter);
      else Object.values(value).forEach(collect);
    }
    collect(f.inputs);
    if (!copies.has(f.command) || patterns.has(f.command)) for (const id of ids) parameterIds.add(id);
    const spec = lookup(f.command);
    features.push({ id: f.id, name: f.name, command: f.command, label: spec.label, role, parameterIds: [...ids] });
  }
  for (const id of parameterIds)
    for (const dep of parameters.get(id)?.dependencies ?? []) parameterIds.add(dep);
  const independent = [...parameterIds].filter(id => Number.isFinite(parameters.get(id)?.definition));
  return { features, parameterIds: [...parameterIds], independent };
}

export function traceGeometry(options, shape, reference, scope, revision) {
  const { state } = options.base;
  const { kind, index } = bindReference(reference, null, shape, scope, revision).$ref;
  if (!["faces", "edges"].includes(kind))
    throw localizedError("请选择面或边", "Select a face or edge");
  const prefix = kind === "faces" ? "face" : "edge";
  const member = state.parts?.find(p => index >= p[prefix + "Start"] && index < p[prefix + "Start"] + p[prefix + "Count"]);
  const object = designObjects(state).find(o => o.ref === (state.featureModel?.output ?? "base") &&
    (member ? o.partId === member.id : o.item == null));
  const result = { reference, kind, objectId: object?.id, partId: member?.id, features: [], parameterIds: [], independent: [] };
  if (!object || !state.featureModel || object.type !== "Part") return { ...result, status: "untracked" };
  return cad.scope(() => {
    // SMP snapshots preserve geometry but lose the kernel's operation history.
    const { objects, featureModel } = editFeatures({ ...options, operations: [{ op: "rebuild" }] });
    const output = objects.get(featureModel.output);
    const body = member ? output[object.item] : output;
    const matches = replayMatches(topologyItems(shape, kind)[index], topologyItems(body, kind));
    if (matches.length !== 1) return { ...result, status: matches.length ? "ambiguous" : "unresolved" };
    const features = featureModel.features.filter(f => object.featureIds.includes(f.id) && objects.has(f.id));
    const roles = tracePath(features, objects, matches[0]);
    const origins = [...roles.values()].filter(role => role === "origin").length;
    return { ...result, status: !origins ? "unresolved" : origins > 1 ? "ambiguous" : "resolved",
      ...originDetails(featureModel, roles) };
  });
}
