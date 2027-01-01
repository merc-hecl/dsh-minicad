import { randomUUID } from "node:crypto";
import { localizedError } from "../shared/errors.js";
import { renameParameters, resolveParameters } from "../shared/parameters.js";
import { dependencies } from "./command-inputs.js";
import { lookup } from "./commands.js";
import { patchProperties } from "./assembly.js";

function reject(id) {
  throw Object.assign(localizedError("装配定义或实例无效", "Invalid assembly definition or member", ": " + id),
    { code: "INVALID_ASSEMBLY_MEMBER", details: { id } });
}

function privateParameters(state, used, prefix) {
  const { parameters, metadata, properties } = state;
  const resolved = new Map(resolveParameters(parameters).map(p => [p.id, p]));
  const names = new Map();
  for (const id of used) {
    if (!resolved.has(id)) reject(id);
    const name = prefix + "__" + id;
    if (parameters.has(name)) reject(name);
    names.set(id, name);
    for (const dep of resolved.get(id).dependencies) used.add(dep);
  }
  for (const [id, name] of names) {
    const original = parameters.get(id), meta = metadata.get(id);
    const value = typeof original === "number" ? original : { expression: renameParameters(original.expression, names) };
    const uid = randomUUID();
    parameters.set(name, value);
    metadata.set(name, { ...meta, uid });
    if (properties[meta.uid]) properties[uid] = { ...properties[meta.uid] };
  }
  return names;
}

function remapBindings(bindings, ids, uids) {
  function remap(value, key) {
    if (Array.isArray(value)) return value.map(item => remap(item, key));
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, remap(v, k)]));
    return (key === "ref" ? ids : uids).get(value) ?? value;
  }
  return Object.fromEntries(Object.entries(bindings).map(([key, binding]) => {
    const path = JSON.parse(key);
    path[1] = ids.get(path[1]) ?? path[1];
    if (path[4]) path[4] = uids.get(path[4]) ?? path[4];
    return [JSON.stringify(path), remap(binding)];
  }));
}

function independent(state, parent, source, change) {
  const { features, properties } = state;
  const { newId, name, code } = change;
  const originals = new Map(features.map(f => [f.id, f]));
  if (!source || newId === "base" || !newId.trim()) reject(newId);
  const group = source.command === "assembly.compose";
  const ids = new Map([[source.id, newId]]), uids = new Map(), used = new Set(), links = new Map();
  for (const [id, target] of ids) {
    const f = originals.get(id);
    if (!f || originals.has(target)) reject(target);
    const deps = dependencies(lookup(f.command), f.inputs, f.overrides);
    links.set(id, deps.links);
    for (const p of deps.parameters) used.add(p);
    if (!group) for (const ref of deps.features) {
      if (ref !== "base" && !ids.has(ref)) ids.set(ref, newId + "__" + ref);
    }
    for (const item of [f, ...f.outputs ?? [], ...f.instances ?? []]) {
      const uid = randomUUID();
      uids.set(item.uid, uid);
      if (properties[item.uid]) properties[uid] = { ...properties[item.uid] };
    }
  }
  const params = privateParameters(state, used, "_" + newId.replace(/[^\p{L}\p{N}_]/gu, "_"));
  const copies = features.filter(f => ids.has(f.id)).map(f => {
    const copy = structuredClone(f);
    copy.id = ids.get(f.id);
    copy.uid = uids.get(f.uid);
    copy.bindings = remapBindings(f.bindings, ids, uids);
    for (const item of [...copy.outputs ?? [], ...copy.instances ?? []]) {
      item.uid = uids.get(item.uid);
      if (item.source) item.source = uids.get(item.source) ?? item.source;
      if (uids.has(item.key)) item.key = uids.get(item.key);
    }
    for (const link of links.get(f.id)) {
      if (link.override) continue;
      const keys = [link.field, ...link.path], key = keys.pop();
      const owner = keys.reduce((v, k) => v[k], copy.inputs);
      const input = owner[key];
      if (link.parameter) input.parameter = params.get(link.parameter);
      if (!link.ref || !ids.has(link.ref)) continue;
      if (typeof input === "string") owner[key] = "@" + ids.get(link.ref);
      else {
        input.ref = ids.get(link.ref);
        if (input.object) input.object = uids.get(input.object) ?? input.object;
      }
    }
    for (const dim of copy.overrides ?? []) {
      if (dim.instance) dim.instance = uids.get(dim.instance) ?? dim.instance;
      if (dim.value?.parameter) dim.value.parameter = params.get(dim.value.parameter);
    }
    if (f === source) {
      copy.name = name ?? code;
      properties[copy.uid] = patchProperties(properties[copy.uid], { code, name: null });
      if (!group && copy.outputs?.[0]) {
        const uid = copy.outputs[0].uid;
        if (properties[uid]) properties[uid] = patchProperties(properties[uid], { code: null, name: null });
      }
    }
    return copy;
  });
  features.splice(features.indexOf(parent), 0, ...copies);
  const paths = new Set();
  for (const mate of parent.inputs.mates ?? []) {
    if (mate.parent === change.member) paths.add(JSON.stringify(["mate", mate.id, "base"]));
    if (mate.child === change.member) paths.add(JSON.stringify(["mate", mate.id, "follower"]));
  }
  for (const [key, binding] of Object.entries(parent.bindings)) {
    if (!paths.has(JSON.parse(key)[0])) continue;
    delete parent.bindings[key];
    Object.assign(parent.bindings, remapBindings({ [key]: binding }, ids, uids));
  }
}

export function editMember(state, parent, change) {
  if (parent.command !== "assembly.compose") reject(parent.id);
  const member = parent.inputs.members.find(m => m.id === change.member);
  if (!member) reject(change.member);
  const ref = change.op === "make_independent" ? change.newId : change.ref;
  if (change.op === "make_independent")
    independent(state, parent, state.features.find(f => f.id === member.ref), change);
  parent.inputs = { ...parent.inputs, members: parent.inputs.members.map(m => m === member ? { ...m, ref } : m) };
}
