import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { extname, join } from "node:path";
import * as cad from "@classcad/smlibwasm";
import { validate } from "../shared/cad-schema.js";
import { localizedError } from "../shared/errors.js";
import { featureOperationsSchema, requestsSchema } from "../shared/features.js";
import { dependencies, executeCommand, invalid } from "./command-inputs.js";
import { lookup } from "./commands.js";
import { resolveParameters } from "./parameters.js";
import { readShape, saveShape, values } from "./model.js";
import { assembly } from "./assembly.js";
import { setSolidNames } from "./naming.js";
import { fileBytes, inside } from "./files.js";

const hash = value => createHash("sha256").update(value).digest("hex");

function missing(kind, id) {
  throw Object.assign(localizedError("设计引用不存在或顺序错误", "Missing or forward design reference", ": " + kind + " " + id),
    { code: "FEATURE_REFERENCE_MISSING", details: { kind, id } });
}

function updateDefinitions(previous, operations) {
  const parameters = new Map(previous?.parameters.map(item => [item.id, item.definition]));
  const features = previous?.features.map(({ id, name, command, inputs, bindings, suppressed, asset }) =>
    ({ id, name, command, inputs, bindings, suppressed, asset })) ?? [];
  let active = previous?.active;
  for (const change of operations) {
    const { op, id, before } = change;
    if (op === "set_parameter") { parameters.set(id, change.value); continue; }
    if (op === "remove_parameter") {
      if (!parameters.delete(id)) missing("parameter", id);
      continue;
    }
    if (op === "rebuild") continue;
    if (id === "base") invalid(id);
    const index = features.findIndex(item => item.id === id);
    const old = features[index];
    if (!old && op !== "upsert") missing("feature", id);
    if (op === "activate") {
      if (lookup(old.command).output === "selection") invalid(id);
      active = id;
      continue;
    }
    if (op === "suppress") { old.suppressed = change.suppressed; continue; }
    if (op === "rebind") { old.bindings = {}; continue; }
    if (old) features.splice(index, 1);
    if (op === "remove_feature") {
      if (active === id) active = undefined;
      continue;
    }
    const position = before ? features.findIndex(item => item.id === before) :
      old && op === "upsert" ? index : features.length;
    if (position < 0) missing("feature", before);
    const { name, command, inputs } = change;
    const same = old?.command === command;
    features.splice(position, 0, op === "move" ? old : {
      id, name, command, inputs, suppressed: old?.suppressed ?? false,
      bindings: same ? old.bindings : {}, asset: same && inputs.file === old.inputs.file ? old.asset : undefined,
    });
    if (!old && !before && lookup(command).output !== "selection") active = id;
  }
  const resolved = resolveParameters(parameters);
  return { parameters: resolved, values: Object.fromEntries(resolved.map(p => [p.id, p.value])), features, active };
}

function featureError(error, feature, index) {
  const description = feature.name + " (" + feature.id + ")";
  return Object.assign(localizedError("特征失败 " + description + "：" + (error.localized?.zh ?? error.message),
    "Feature failed " + description + ": " + (error.localized?.en ?? error.message)),
    { code: error.code ?? "FEATURE_FAILED", details: { ...error.details, featureId: feature.id },
      operationIndex: index, operation: feature.command });
}

function importAsset(feature, options) {
  const { base, directory, materials, resourceRead } = options;
  const name = feature.inputs.file;
  if (typeof name !== "string" || ![".smp", ".smb", ".step", ".stp", ".usd", ".usda", ".dxf", ".stl"].includes(extname(name).toLowerCase())) invalid("file");
  const data = feature.asset
    ? readFileSync(inside(base.run ? join(base.folder, "..") : base.folder, feature.asset))
    : readFileSync(inside(directory, name));
  if (!feature.asset) resourceRead(name, data);
  feature.asset = "features/assets/" + hash(data);
  materials?.set(feature.asset, data);
  return data;
}

function presentation(output, name) {
  if (Array.isArray(output) && output.every(item => item instanceof cad.Part))
    return assembly(output.map((shape, i) => ({ shape, id: "body-" + (i + 1), name: name + " " + (i + 1) })));
  if (output instanceof cad.Part)
    return setSolidNames(output, output.solids().map((_, i, list) => list.length === 1 ? name : name + " " + (i + 1)));
  return output;
}

function historyInputs(features, requests) {
  const required = new Set();
  for (const item of [...features, ...requests]) {
    if (!["select.new", "select.derivedFrom", "select.joining"].includes(item.command)) continue;
    for (const ref of dependencies(lookup(item.command), item.inputs).features) required.add(ref);
  }
  for (let i = features.length - 1; i >= 0; i--) {
    const feature = features[i];
    if (!required.has(feature.id)) continue;
    for (const ref of dependencies(lookup(feature.command), feature.inputs).features) required.add(ref);
  }
  return required;
}

function evaluate(options) {
  const { base, current, operations, materials, checkpoint, snapshot, requests } = options;
  const previous = base?.state.featureModel;
  const model = updateDefinitions(previous, operations);
  model.version = 2;
  model.baseRevision = previous ? previous.baseRevision : base?.state.revision ?? 0;
  const results = new Map(), signatures = new Map(), rebuiltFeatureIds = [], reusedFeatureIds = [];
  const objects = { has: id => results.has(id), get: id => results.get(id)?.() };
  const prior = new Map(previous?.features.map(feature => [feature.id, feature]));
  if (model.baseRevision) {
    const original = snapshot(model.baseRevision);
    const source = previous ? readShape(readFileSync(join(original.folder, "model.smp")), "model.smp", original.state.parts, original.state.entities) : current;
    results.set("base", () => source.parts ? source.parts.map(member => member.shape) : source);
    signatures.set("base", model.baseRevision);
  }
  const full = operations.some(change => change.op === "rebuild");
  const history = historyInputs(model.features, requests);
  for (const [index, feature] of model.features.entries()) {
    try {
      const { id, command, inputs, bindings } = feature;
      const spec = lookup(command);
      if (spec.mode !== "feature" && spec.output !== "selection") invalid(command);
      feature.dependencies = dependencies(spec, inputs);
      const parents = feature.dependencies.features;
      for (const ref of parents) if (!signatures.has(ref)) missing("feature", ref);
      const resolved = values(inputs, model.values);
      feature.blockedBy = parents.filter(ref => !objects.has(ref));
      signatures.set(id, null);
      const file = spec.fields.some(field => field.type === "file") ? importAsset(feature, options) : null;
      if (feature.suppressed || feature.blockedBy.length) continue;
      const signature = () => hash(JSON.stringify([cad.version, command, resolved, bindings, feature.asset, parents.map(ref => signatures.get(ref))]));
      const key = signature();
      const cache = "features/cache/" + key + ".smp";
      const replay = full || history.has(id);
      const folder = base?.run ? join(base.folder, "..") : base?.folder;
      const cached = !replay && folder && fileBytes(join(folder, cache));
      const previousFeature = prior.get(id);
      const unchanged = !replay && previousFeature?.fingerprint === key;
      let output;
      function materialize() {
        if (output) return output;
        output = cached ? cad.fromSmp(cached) : executeCommand(spec, resolved, { objects, bindings, file: () => file });
        if (output instanceof cad.Part && (!output.isValid() || !(output.volume > 0))) invalid(command);
        return output;
      }
      if (cached || unchanged && previousFeature.output !== "Part") {
        reusedFeatureIds.push(id);
        feature.output = previousFeature?.fingerprint === key ? previousFeature.output : "Part";
        if (cached) materials?.set(cache, cached);
      } else {
        const value = materialize();
        rebuiltFeatureIds.push(id);
        feature.output = Array.isArray(value) ? value.map(item => item.constructor.name) : value.constructor.name;
        if (value instanceof cad.Part) {
          if (materials) materials.set("features/cache/" + signature() + ".smp", saveShape(value));
          checkpoint?.(presentation(value, feature.name), feature.name, command);
        }
      }
      feature.fingerprint = signature();
      signatures.set(id, feature.fingerprint);
      results.set(id, materialize);
    } catch (error) {
      throw featureError(error, feature, index);
    }
  }
  const available = model.features.filter(item => objects.has(item.id) && lookup(item.command).output !== "selection");
  model.output = available.some(item => item.id === model.active) ? model.active : available.at(-1)?.id ?? (model.baseRevision ? "base" : undefined);
  return { model, objects, featureChanges: { rebuiltFeatureIds, reusedFeatureIds } };
}

export function editFeatures(options) {
  validate(options.operations, featureOperationsSchema, "operations");
  const { model, objects, featureChanges } = evaluate({ ...options, requests: [] });
  if (!model.output) throw localizedError("请保留至少一个可用的几何特征", "Keep at least one available geometry feature");
  const active = model.features.find(item => item.id === model.output);
  const output = objects.get(model.output);
  const shape = presentation(output, active?.name ?? "base");
  return { shape, featureModel: model, featureChanges };
}

function selection(items) {
  return [items].flat().map(item => ({
    kind: item instanceof cad.Face ? "faces" : "edges", type: item.geomType,
    center: [...item.center()], ...(item instanceof cad.Face ? { area: item.area } : { length: item.length }),
  }));
}

export function requestCommands(options) {
  const { requests, directory, withData, files } = options;
  validate(requests, requestsSchema, "requests");
  const { objects, model } = evaluate({ ...options, operations: [] });
  return requests.map(({ command, inputs }) => {
    const spec = lookup(command);
    if (spec.mode === "feature") invalid(command);
    const result = executeCommand(spec, values(inputs, model.values), { objects, bindings: {} });
    if (spec.mode === "query") return { command, value: spec.output === "selection" ? selection(result) : result };
    const bytes = Buffer.from(spec.output === "png" ? result.data : result);
    const name = command + "-" + randomUUID() + "." + spec.output;
    const file = "exports/" + name;
    const path = inside(directory, file);
    files.set(path, bytes);
    return { command, name, file, path, bytes: bytes.length, ...(withData ? { data: bytes.toString("base64") } : {}) };
  });
}
