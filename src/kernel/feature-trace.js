import * as cad from "@classcad/smlibwasm";
import { externalSummary } from "./external.js";
import { activeTopology, designObjects } from "../shared/design.js";
import { localizedError } from "../shared/errors.js";
import { constrained } from "../shared/sketch.js";
import { bindReference, topologyItems } from "./inspection.js";
import { editFeatures } from "./features.js";
import { lookup } from "./commands.js";
import { dimensionSource, effectiveDimensions, effectiveInputs, isDrill, isPattern, layouts, refId } from "../shared/feature-dimensions.js";
import { traceDimensions } from "./feature-dimensions.js";
import { traceSketch } from "./sketch-trace.js";
import { copies, replayMatches, transformItem } from "./topology.js";
import { unplace } from "./structure.js";

const bools = new Set(["part.cut", "part.fuse", "part.intersect", "part.merge"]);
const shellCommands = new Set(["part.shell", "part.shellWalls"]);
const profiles = new Set(["Sketch", "Wire", "Edge", "Shell", "Face"]);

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

function tracePath(features, objects, picked) {
  const roles = new Map();
  const ids = new Map(features.map(f => [f.id, f]));
  function includeProfiles(feature) {
    for (const { ref, path } of feature.dependencies.links) {
      const parent = ids.get(ref);
      if (!parent || !profiles.has(parent.output) || !path.every(Number.isInteger)) continue;
      include(ref, parent.output === "Sketch" ? "profile" : ["Shell", "Face"].includes(parent.output) ? "surface" : "curve");
    }
  }
  function include(id, role) {
    const f = ids.get(id);
    if (!f || roles.has(id)) return;
    roles.set(id, role);
    includeProfiles(f);
    const parents = inputs(f);
    if (copies.has(f.command) || isPattern(f.command) || role === "input" && bools.has(f.command)) {
      for (const ref of parents) include(ref, "input");
    }
    for (const key of ["plane", "axis", "origin", "normal", "direction", "startTangent", "endTangent", "up"]) {
      const parent = refId(f.inputs[key]);
      if (ids.get(parent)?.command.startsWith("datum.")) include(parent, "datum");
    }
  }
  const output = features.at(-1);
  if (output && profiles.has(output.output)) {
    include(output.id, "origin");
    return roles;
  }
  const matched = new Set();
  for (const feature of features) {
    const parts = [objects.get(feature.id)].flat().filter(s => s instanceof cad.Part);
    if (parts.length && picked.derivedFrom(parts).length) matched.add(feature.id);
  }
  for (const f of features) {
    if (!matched.has(f.id) || f.command === "select.colored" || f.command === "part.compound") continue;
    if (isDrill(f.command) && !picked.derivedFrom(objects.trace.get(f.id).tools).length) continue;
    const prior = inputs(f).filter(id => matched.has(id));
    const base = typeof f.inputs.body === "string" ? f.inputs.body.slice(1) : f.inputs.body?.ref;
    if (!prior.length) include(f.id, "origin");
    else if (shellCommands.has(f.command) || bools.has(f.command) && prior.some(id => id !== base))
      include(f.id, "operation");
  }
  return roles;
}

function unwrapCopies(features, objects, picked) {
  const transforms = [];
  const path = [picked[0]];
  for (let i = features.length - 1; i >= 0; i--) {
    const f = features[i];
    if (!copies.has(f.command)) continue;
    const output = objects.get(f.id);
    if (!(output instanceof cad.Part) || !picked.derivedFrom(output).length) continue;
    const { args } = objects.trace.get(f.id);
    const kind = picked[0] instanceof cad.Face ? "faces" : "edges";
    const matched = output[kind]().filter(s => picked.derivedFrom(s).length);
    if (matched.length !== 1) break;
    const source = transformItem(matched[0], f.command, args, true);
    const matches = replayMatches(source, args.body[kind]());
    if (matches.length !== 1) break;
    picked = new cad.ShapeList(matches[0]);
    path.push(matches[0]);
    transforms.push(f.id);
  }
  return { picked, transforms, path };
}

function traceRegions(model, objects, kind, path, featureIds) {
  const regions = [];
  for (const feature of model.features) {
    for (const trace of activeTopology(feature)) {
      if (trace.kind !== kind || trace.scope !== "region" || !featureIds.includes(trace.ref)) continue;
      if (trace.path.includes(".derivedFrom") || trace.path.includes(".newSince")) continue;
      if (feature.command === "select.region" && trace.path !== "selection") continue;
      const output = objects.get(trace.ref);
      const body = Array.isArray(output) ? output[objects.members(trace.ref)?.findIndex(m => m.uid === trace.object)] : output;
      if (!body) continue;
      const items = topologyItems(body, kind);
      const matches = items.derivedFrom(path);
      const included = matches.length === 1 ? matches : matches.filter(m => path.some(p => replayMatches(p, [m]).length));
      if (!trace.indices.some(i => items[i] && included.some(s => s.equals(items[i])))) continue;
      regions.push({ uid: feature.uid + ":" + trace.path, featureId: feature.id, name: feature.name,
        path: trace.path, ref: trace.ref, count: trace.indices.length, area: trace.area, length: trace.length });
    }
  }
  return regions;
}

function locations(features, objects, roles, picked) {
  const matches = [];
  for (const f of features) {
    if (!roles.has(f.id) || !layouts.has(f.command)) continue;
    const holes = isDrill(f.command);
    const members = holes ? f.instances : f.outputs;
    const bodies = holes ? objects.trace.get(f.id).tools : objects.get(f.id);
    for (const [index, shape] of bodies.entries()) {
      if (!picked.derivedFrom(shape).length) continue;
      matches.push({ featureId: f.id, index, count: members.length, ...members[index] });
    }
  }
  return matches;
}

function primaryField(feature, picked, objects) {
  if (!feature) return;
  if (feature.command === "part.box") {
    const face = picked[0] instanceof cad.Face;
    const body = objects.get(feature.id);
    const source = (face ? body.faces() : body.edges()).filter(item => picked.derivedFrom(item).length);
    if (source.length !== 1) return;
    const axis = face ? source[0].normalAt() : source[0].direction;
    return ["length", "width", "height"][[...axis].findIndex(v => Math.abs(v) > 0.999999)];
  }
  if (feature.command === "part.cylinder") return ["plane", "line"].includes(picked[0].geomType) ? "height" : "radius";
}

function originDetails(model, roles, instance, sketch) {
  const parameters = new Map(model.parameters.map(p => [p.id, p]));
  const byId = new Map(model.features.map(f => [f.id, f]));
  const pattern = byId.get(instance?.featureId);
  const source = pattern && dimensionSource(pattern, byId);
  const patch = pattern && effectiveDimensions(pattern, instance.uid);
  const constrainedProfile = sketch && byId.get(sketch.featureId).command === "sketch.constrained";
  const parameterIds = new Set();
  const features = [];
  const dimensions = [];
  for (const f of model.features) {
    const role = roles.get(f.id);
    if (!role || f.command === "select.colored") continue;
    const ids = new Set();
    function collect(value) {
      if (!value || typeof value !== "object" || value.ref) return;
      if (value.parameter) ids.add(value.parameter);
      else Object.values(value).forEach(collect);
    }
    const profile = sketch?.featureId === f.id ? sketch : undefined;
    const args = { ...effectiveInputs(f) };
    if (f === pattern && layouts.get(f.command) === "locations") args.points = [args.points[instance.index]];
    if (profile) collect(profile.constraints);
    else if (f === source) collect({ ...args, ...patch });
    else collect(args);
    if (!copies.has(f.command)) for (const id of ids) parameterIds.add(id);
    const driving = !f.solution && (["profile", "surface", "curve"].includes(role) || role === "origin" && !constrainedProfile);
    if (f === pattern && source)
      dimensions.push(...traceDimensions(f, source, instance, undefined, model.values));
    else if (!layouts.has(f.command) && f !== source && (profile || shellCommands.has(f.command) || driving))
      dimensions.push(...traceDimensions(f, f, undefined, profile, model.values));
    const spec = lookup(f.command);
    const references = Object.fromEntries(["plane", "face", "axis", "origin", "normal", "direction", "xDir", "startTangent", "endTangent", "up"]
      .filter(k => args[k] != null).map(k => [k, args[k]]));
    features.push({ id: f.id, name: f.name, command: f.command, label: spec.label, role, parameterIds: [...ids], references,
      ...(f.external && { external: externalSummary(f) }) });
  }
  for (const id of parameterIds)
    for (const dep of parameters.get(id)?.dependencies ?? []) parameterIds.add(dep);
  const independent = [...parameterIds].filter(id => Number.isFinite(parameters.get(id)?.definition));
  return { features, parameterIds: [...parameterIds], independent, dimensions, instance, sketch };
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
  const result = { reference, kind, objectId: object?.id, partId: member?.id, features: [], parameterIds: [], independent: [], dimensions: [] };
  if (!object || !state.featureModel || object.type !== "Part" && !profiles.has(object.type)) return { ...result, status: "untracked" };
  return cad.scope(() => {
    // SMP snapshots preserve geometry but lose the kernel's operation history.
    const { objects, featureModel } = editFeatures({ ...options, trace: true, operations: [{ op: "rebuild" }] });
    const output = objects.get(featureModel.output);
    const body = member ? output[object.item] : output;
    const matches = replayMatches(topologyItems(shape, kind)[index], topologyItems(body, kind));
    if (matches.length !== 1) return { ...result, status: matches.length ? "ambiguous" : "unresolved" };
    const occurrence = featureModel.assembly?.instances.find(i => i.partId === member?.id && i.partId);
    const features = featureModel.features.filter(f => object.featureIds.includes(f.id) && objects.has(f.id) && f.command !== "assembly.compose");
    let item = matches[0];
    if (occurrence) {
      const uses = featureModel.assembly.instances.filter(i => i.ref === occurrence.ref);
      const path = occurrence.path;
      const mobility = featureModel.assembly.mobility.filter(m => m.path.every((id, i) => id === path[i]));
      result.occurrence = { ...occurrence, uses: uses.map(i => i.path), mobility };
      const original = unplace(item, occurrence.placements);
      const source = replayMatches(original, topologyItems(objects.get(occurrence.ref), kind));
      if (source.length !== 1) return { ...result, status: source.length ? "ambiguous" : "unresolved" };
      item = source[0];
    }
    let picked = new cad.ShapeList(item);
    if (item instanceof cad.Edge && item.geomType === "circle") {
      const walls = (occurrence ? objects.get(occurrence.ref) : body).faces().filter(f => ["cylinder", "cone"].includes(f.geomType) && f.edges().some(e => e.equals(item)));
      if (walls.length === 1) picked = new cad.ShapeList(walls[0]);
    }
    const unwrapped = unwrapCopies(features, objects, picked);
    const path = picked[0] === item ? unwrapped.path : unwrapCopies(features, objects, new cad.ShapeList(item)).path;
    result.regions = traceRegions(featureModel, objects, kind, path, object.featureIds);
    picked = unwrapped.picked;
    const roles = tracePath(features, objects, picked);
    for (const id of unwrapped.transforms) roles.set(id, "operation");
    const origins = [...roles.values()].filter(role => role === "origin").length;
    const instances = locations(features, objects, roles, picked);
    const sketches = features.filter(f => roles.has(f.id) && constrained(f.command)).map(profile => {
      const placement = features.find(f => roles.has(f.id) && f.command === "sketch.onPlane" && refId(f.inputs.profile) === profile.id);
      return traceSketch(profile, objects, picked[0], placement);
    }).filter(Boolean);
    const sketch = sketches.length === 1 ? sketches[0] : undefined;
    const ambiguous = origins > 1 || instances.length > 1;
    const details = originDetails(featureModel, roles, instances.length === 1 ? instances[0] : undefined, sketch);
    if (ambiguous || !origins) return { ...result, ...details, instance: undefined, dimensions: [],
      status: ambiguous ? "ambiguous" : "unresolved" };
    const origin = features.find(f => roles.get(f.id) === "origin");
    if (isDrill(origin.command)) details.placement = objects.trace.get(origin.id).placement;
    const primary = primaryField(origin, picked, objects);
    const rank = d => shellCommands.has(objects.feature(d.id).command) ? 0 : d.id !== origin.id ? 3 : d.field === primary ? 1 : 2;
    details.dimensions.sort((a, b) => rank(a) - rank(b));
    return { ...result, ...details, status: "resolved" };
  });
}
