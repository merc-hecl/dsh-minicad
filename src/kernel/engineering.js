import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { localizedError } from "../shared/errors.js";
import { designObjects } from "../shared/design.js";
import { values, checkShape } from "./model.js";

export function outputIdentity(feature, features, resolved) {
  const inputs = feature.inputs;
  const parts = [feature.output].flat();
  const sources = feature.command === "part.compound" ? [inputs.bodies].flat().flatMap((item, index) => {
    const ref = typeof item === "string" ? item.slice(1) : item.ref;
    const outputs = features.get(ref)?.outputs ?? [];
    if (item.item == null && !item.object) return outputs.map(output => output.uid);
    const path = Array.isArray(inputs.bodies) ? "bodies." + index : "bodies";
    const key = JSON.stringify([path, ref, "item", item.item]);
    return [item.object ?? feature.bindings[key]?.uid];
  }) : [];
  const keys = parts.map((type, index) => {
    if (sources.length === parts.length && sources[index]) return sources[index];
    if (feature.command === "part.locations") return JSON.stringify(inputs.points[index]);
    if (feature.command === "part.grid") return JSON.stringify([index % resolved.xCount, Math.floor(index / resolved.xCount)]);
    return JSON.stringify([type, index]);
  });
  const available = new Map();
  for (const item of feature.outputs ?? []) {
    if (!available.has(item.key)) available.set(item.key, []);
    available.get(item.key).push(item);
  }
  return keys.map((key, index) => {
    const item = available.get(key)?.shift();
    return { key, source: sources.length === parts.length ? sources[index] : undefined, uid: item?.uid ?? (feature.outputs ? randomUUID() : feature.uid + ":" + index) };
  });
}

function parametersIn(value, result) {
  if (!value || typeof value !== "object") return;
  if (typeof value.parameter === "string") result.add(value.parameter);
  for (const field of Object.values(value)) parametersIn(field, result);
}

export function stateGraph(state, root) {
  const model = state.featureModel ?? { baseRevision: state.revision, baseUid: "base", parameters: [], components: [], features: [], objects: designObjects(state) };
  return designGraph(model, root, state);
}

export function designGraph(model, root, state) {
  const nodes = [], edges = [];
  const add = (kind, id, uid, name, state = "active") => {
    const key = kind + ":" + id;
    nodes.push({ key, kind, id, uid: uid ?? key, name, state, properties: model.properties?.[uid] });
    return key;
  };
  const link = (from, to, relation) => edges.push({ from, to, relation });
  if (model.baseRevision) add("feature", "base", model.baseUid, "base");
  for (const p of model.parameters) {
    const key = add("parameter", p.id, p.uid, p.id);
    Object.assign(nodes.at(-1), { value: p.value, unit: p.unit, definition: p.definition, constraints: p.constraints });
    for (const ref of p.dependencies) link("parameter:" + ref, key, "expression");
  }
  for (const item of model.components) add("component", item.id, item.uid, item.name);
  const outputs = Map.groupBy(model.objects ?? [], item => item.ref);
  for (const f of model.features) {
    const key = add("feature", f.id, f.uid, f.name, f.suppressed ? "suppressed" : f.deferred ? "deferred" : f.blockedBy?.length ? "blocked" : "active");
    Object.assign(nodes.at(-1), { command: f.command, fingerprint: f.fingerprint });
    if (f.component !== "root") link("component:" + f.component, key, "contains");
    for (const ref of f.dependencies?.features ?? []) {
      link("feature:" + ref, key, "input");
      const selected = new Set(Object.entries(f.bindings).filter(([path]) => {
        const [, source, kind] = JSON.parse(path);
        return source === ref && kind === "item";
      }).map(([, item]) => item.uid));
      for (const item of outputs.get(ref) ?? [])
        if (!selected.size || selected.has(item.id)) link("object:" + item.id, key, "uses");
    }
    for (const trace of f.evolution ?? []) {
      const id = f.uid + ":" + trace.path;
      const topology = add("topology", id, id, trace.path);
      nodes.at(-1).trace = trace;
      link("feature:" + trace.ref, topology, trace.mode);
      link(topology, key, "selection");
    }
    for (const p of f.dependencies?.parameters ?? []) link("parameter:" + p, key, "dimension");
  }
  for (const item of model.objects ?? []) {
    const key = add("object", item.id, item.id, item.name);
    link("feature:" + item.ref, key, "output");
    if (item.source) link("object:" + item.source, key, "instance");
  }
  for (const rule of model.requirements ?? []) {
    const key = add("requirement", rule.id, rule.uid, rule.name ?? rule.id, rule.status);
    const params = new Set();
    parametersIn(rule.check, params);
    for (const id of params) link("parameter:" + id, key, "limit");
    const target = rule.target ?? model.output;
    if (target) link("feature:" + target, key, "measures");
  }
  for (const part of state?.parts ?? []) {
    const key = add("part", part.id, "part:" + part.id, part.name);
    const output = model.objects.find(o => o.id === part.id || o.partId === part.id);
    if (output) link("object:" + output.id, key, "member");
  }
  for (const relation of state?.relationships ?? []) {
    const key = add("relationship", relation.id, "relationship:" + relation.id, relation.kind, relation.issue ? "unresolved" : "active");
    for (const endpoint of relation.endpoints) link("part:" + endpoint.entity.id, key, endpoint.role);
  }
  for (const element of state?.building?.elements ?? []) {
    const key = add("element", element.id, "element:" + element.id, element.kind);
    if (element.wallId) link("element:" + element.wallId, key, "hosts");
    if (state.parts?.some(p => p.id === element.id)) link(key, "part:" + element.id, "body");
  }
  if (!root) return { nodes, edges };
  const focus = nodes.find(node => node.key === root || node.uid === root)?.key;
  if (!focus) throw Object.assign(localizedError("工程对象不存在", "Engineering object not found", ": " + root),
    { code: "OBJECT_MISSING", details: { root } });
  const visit = (from, to) => {
    const adjacency = Map.groupBy(edges, edge => edge[from]);
    const result = new Set([focus]);
    for (const key of result)
      for (const edge of adjacency.get(key) ?? []) result.add(edge[to]);
    result.delete(focus);
    return [...result];
  };
  const upstream = visit("to", "from"), downstream = visit("from", "to");
  const selected = new Set([focus, ...upstream, ...downstream]);
  return { focus, upstream, downstream, nodes: nodes.filter(n => selected.has(n.key)),
    edges: edges.filter(e => selected.has(e.from) && selected.has(e.to)) };
}

export function applyProperties(model, operations) {
  const nodes = designGraph(model).nodes;
  for (const change of operations) {
    if (change.op !== "properties") continue;
    const node = nodes.find(n => n.key === change.object || n.uid === change.object);
    if (!node) throw localizedError("工程对象不存在", "Engineering object not found", ": " + change.object);
    model.properties[node.uid] = change.properties;
  }
  const names = new Map();
  for (const item of model.objects) {
    const name = model.properties[item.id]?.name;
    if (typeof name === "string" && name.trim()) item.name = name;
    else if (names.has(item.source)) item.name = names.get(item.source);
    names.set(item.id, item.name);
  }
}

export function lifecycle(before, after) {
  const index = model => new Map((model ? designGraph(model).nodes : []).map(node => [node.uid, node]));
  const a = index(before), b = index(after);
  return {
    created: [...b.keys()].filter(uid => !a.has(uid)),
    removed: [...a.keys()].filter(uid => !b.has(uid)),
    changed: [...b.keys()].filter(uid => a.has(uid) && !isDeepStrictEqual(a.get(uid), b.get(uid))),
  };
}

export function topologyChanges(before, after) {
  const traces = model => new Map((model?.features ?? []).flatMap(feature =>
    (feature.evolution ?? []).map(trace => [feature.uid + ":" + trace.path, trace])));
  const a = traces(before), b = traces(after);
  return [...new Set([...a.keys(), ...b.keys()])].flatMap(uid => {
    const prior = a.get(uid), current = b.get(uid);
    if (isDeepStrictEqual(prior, current)) return [];
    return [{ uid, before: prior, after: current }];
  });
}

export function diagnostic(error) {
  return { code: error.code ?? "EVALUATION_FAILED", message: error.localized ?? error.message,
    operation: error.operation, index: error.operationIndex, details: error.details, validation: error.validation };
}

export function evaluateRequirements(model, shape, objects) {
  for (const rule of model.requirements) {
    const feature = model.features.find(f => f.id === (rule.target ?? model.output));
    rule.evidence = { feature: rule.target ?? model.output, uid: rule.targetUid ?? feature?.uid, fingerprint: feature?.fingerprint };
    try {
      if (rule.target && (!objects.has(rule.target) || rule.targetUid && feature?.uid !== rule.targetUid))
        throw Object.assign(localizedError("测量对象已失效", "Measurement target unavailable"), { code: "TARGET_UNAVAILABLE" });
      if (rule.target) rule.targetUid = feature?.uid;
      const body = rule.target ? objects.get(rule.target) : shape;
      const [check] = values([rule.check], model.values);
      const { results: [result] } = checkShape(body, [check], "requirement:" + rule.uid, 0);
      rule.evidence.result = result;
      rule.status = result.passed ? "passed" : "failed";
    } catch (error) {
      rule.status = "unresolved";
      rule.evidence.error = diagnostic(error);
    }
  }
}
