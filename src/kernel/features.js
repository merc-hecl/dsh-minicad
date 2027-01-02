import { directModel, directProperties, applyProperties, designGraph, lifecycle, outputIdentity, topologyChanges } from "./engineering.js";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as cad from "@classcad/smlibwasm";
import { validate } from "../shared/cad-schema.js";
import { localizedError } from "../shared/errors.js";
import { featureOperationsSchema, isMetadataEdit, requestsSchema } from "../shared/features.js";
import { dependencies, executeCommand, invalid } from "./command-inputs.js";
import { designContext, rebuiltView } from "../shared/design.js";
import { datumShape, documentObjects, scenePreview } from "./design-scene.js";
import { lookup } from "./commands.js";
import { resolveParameters } from "../shared/parameters.js";
import { effectiveInputs, isDrill, layouts, seedSteps } from "../shared/feature-dimensions.js";
import { checkDimensions, setDimension } from "./feature-dimensions.js";
import { featureIssue, parameterIssue, repairInput } from "./feature-repair.js";
import { readShape, saveShape, values } from "./model.js";
import { assembly, patchProperties } from "./assembly.js";
import { setSolidNames } from "./naming.js";
import { fileBytes, inside } from "./files.js";
import { externalBodies, externalOrigins, importAsset, stepProvenance } from "./external.js";
import { affectedFeatures, externalReview } from "./external-review.js";
import { assemblyStructure } from "./structure.js";
import { editMember } from "./assembly-edit.js";
import { editMate } from "./mates.js";

const hash = value => createHash("sha256").update(value).digest("hex");

function missing(kind, id) {
  throw Object.assign(localizedError("设计引用不存在或顺序错误", "Missing or forward design reference", ": " + kind + " " + id),
    { code: "FEATURE_REFERENCE_MISSING", details: { kind, id } });
}

function updateDefinitions(previous, operations) {
  const parameters = new Map(previous?.parameters.map(item => [item.id, item.definition]));
  const metadata = new Map(previous?.parameters.map(({ id, uid, unit }) => [id, { uid, unit }]));
  const properties = { ...previous?.properties };
  const features = previous?.features.map(({ id, name, command, inputs, bindings, suppressed, asset, external, uid, component, outputs, evolution, overrides, instances }) =>
    ({ id, name, command, inputs, bindings: structuredClone(bindings), suppressed, asset, external, uid, component, outputs, evolution, overrides, instances })) ?? [];
  const components = new Map(previous?.components.map(c => [c.id, c]));
  let active = previous?.active, rollback = previous?.rollback ?? null;
  for (const change of operations) {
    const { op, id, before } = change;
    if (op === "set_parameter") {
      parameters.set(id, change.value);
      const meta = metadata.get(id) ?? {};
      const uid = meta.uid ?? randomUUID();
      metadata.set(id, { uid, unit: change.unit ?? meta.unit });
      if (change.properties) properties[uid] = patchProperties(properties[uid], change.properties);
      continue;
    }
    if (op === "remove_parameter") {
      if (!parameters.delete(id)) missing("parameter", id);
      continue;
    }
    if (op === "rebuild" || op === "properties" || isMetadataEdit(change)) continue;
    if (op === "component") {
      if (id === "root") invalid(id);
      components.set(id, { id, uid: components.get(id)?.uid ?? randomUUID(), name: change.name });
      continue;
    }
    if (op === "remove_component") {
      if (!components.delete(id)) missing("component", id);
      continue;
    }
    if (id === "base") throw Object.assign(localizedError("base 是基础模型的保留标识，请使用其他特征 ID",
      "Feature ID 'base' is reserved for the input model. Choose a different feature ID."), {
      code: "RESERVED_FEATURE_ID", details: { featureId: id },
    });
    const index = features.findIndex(item => item.id === id);
    const old = features[index];
    if (op === "roll") {
      if (id && !old) missing("feature", id);
      rollback = id ?? null;
      continue;
    }
    if (!old && op !== "upsert") missing("feature", id);
    if (op === "update_external") continue;
    if (["set_mate", "remove_mate", "set_pose"].includes(op)) { editMate(old, change); continue; }
    if (op === "make_independent" || op === "replace_member") {
      editMember({ features, parameters, metadata, properties }, old, change);
      continue;
    }
    if (op === "set_dimension") { setDimension(old, change); continue; }
    if (op === "rename") { old.name = change.name; continue; }
    if (op === "assign") { old.component = change.component; continue; }
    if (op === "repair") { repairInput(old, change); continue; }
    if (op === "activate") {
      if (lookup(old.command).output === "selection") invalid(id);
      active = id;
      continue;
    }
    if (op === "suppress") { old.suppressed = change.suppressed; continue; }
    if (op === "rebind") { old.bindings = {}; continue; }
    if (old) features.splice(index, 1);
    if (op === "remove_feature") {
      if (rollback === id) rollback = null;
      if (active === id) active = undefined;
      continue;
    }
    const position = before ? features.findIndex(item => item.id === before) :
      old && op === "upsert" ? index : !old && rollback ? features.findIndex(f => f.id === rollback) + 1 : features.length;
    if (position < 0) missing("feature", before);
    const { name, command, inputs } = change;
    const same = old?.command === command;
    features.splice(position, 0, op === "move" ? old : {
      id, name, command, inputs, uid: old?.uid ?? randomUUID(), component: change.component ?? old?.component ?? "root", suppressed: old?.suppressed ?? false,
      outputs: same ? old.outputs : undefined, evolution: same ? old.evolution : undefined,
      overrides: same ? old.overrides : undefined, instances: same ? old.instances : undefined,
      bindings: same ? old.bindings : {}, asset: same && inputs.file === old.inputs.file ? old.asset : undefined,
      external: same ? old.external : undefined,
    });
    if (!old && !before && rollback) rollback = id;
    if (!old && !before && !rollback && lookup(command).output !== "selection") active = id;
  }
  for (const item of features) if (item.component !== "root" && !components.has(item.component)) missing("component", item.component);
  let resolved;
  try { resolved = resolveParameters(parameters); }
  catch (error) {
    if (error.details?.path) error.details.issue = parameterIssue(error, previous, operations);
    throw error;
  }
  for (const item of resolved) {
    Object.assign(item, metadata.get(item.id));
    item.uid ??= randomUUID();
  }
  for (const item of components.values()) item.uid ??= randomUUID();
  return { properties, parameters: resolved, values: Object.fromEntries(resolved.map(p => [p.id, p.value])), features, active, components: [...components.values()], rollback };
}

function featureError(error, feature, index) {
  const description = feature.name + " (" + feature.id + ")";
  return Object.assign(localizedError("特征失败 " + description + "：" + (error.localized?.zh ?? error.message),
    "Feature failed " + description + ": " + (error.localized?.en ?? error.message)),
    { code: error.code ?? "FEATURE_FAILED", details: { ...error.details, featureId: feature.id },
      operationIndex: index, operation: feature.command });
}

function presentation(output, name, members) {
  if (output.datum) return datumShape(output);
  if (Array.isArray(output) && output.every(item => item instanceof cad.Part))
    return assembly(output.map((shape, i) => ({ shape, id: members[i].partId ?? members[i].id, name: members[i].name, properties: members[i].properties })));
  if (output instanceof cad.Part)
    return setSolidNames(output, output.solids().map((_, i, list) => list.length === 1 ? name : name + " " + (i + 1)));
  return output;
}

function needsHistory(input) {
  return input && typeof input === "object" && (input.derivedFrom || input.newSince || Number.isInteger(input.face) ||
    input.ref && (input.scope || input.index !== undefined || input.pick !== undefined) || Object.values(input).some(needsHistory));
}

function historyInputs(features, requests, drawingOutput) {
  const required = new Set();
  if (drawingOutput) required.add(drawingOutput);
  for (const item of [...features, ...requests]) {
    if (lookup(item.command).output !== "selection" && !needsHistory(item.inputs)) continue;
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
  model.version = 4;
  model.baseRevision = previous ? previous.baseRevision : base?.state.revision ?? 0;
  if (model.baseRevision) {
    model.baseUid = previous?.baseUid ?? randomUUID();
    model.baseModelFile = previous?.baseModelFile;
  }
  const results = new Map(), signatures = new Map(), rebuiltFeatureIds = [], reusedFeatureIds = [];
  const currentFeatures = new Map(model.features.map(item => [item.id, item]));
  const externalEdits = new Map(), external = [];
  for (const op of operations) {
    if (op.op !== "update_external") continue;
    if (!currentFeatures.has(op.id) || externalEdits.has(op.id)) invalid(op.id);
    externalEdits.set(op.id, op);
  }
  const drawing = base?.state.drawings?.length || operations.some(o => o.op === "set_drawing");
  const history = historyInputs(model.features, requests, drawing && (model.rollback ?? model.active ?? model.features.at(-1)?.id));
  const original = model.baseRevision ? snapshot(model.baseRevision, model.baseModelFile) : null;
  const baseMembers = original?.state.parts?.map(p => ({ uid: "base:" + p.id }));
  const objects = { feature: id => currentFeatures.get(id), members: id => id === "base" ? baseMembers : currentFeatures.get(id)?.outputs,
    has: id => results.has(id), get: id => results.get(id)?.(), trace: options.trace || history.size ? new Map() : undefined };
  const prior = new Map(previous?.features.map(feature => [feature.id, feature]));
  if (original) {
    const source = previous ? readShape(readFileSync(join(original.folder, "model.smp")), "model.smp", original.state.parts, original.state.entities) : current;
    results.set("base", () => source.parts ? source.parts.map(member => member.shape) : source);
    signatures.set("base", model.baseRevision);
  }
  const cursor = model.rollback ? model.features.findIndex(f => f.id === model.rollback) : model.features.length;
  const full = operations.some(change => change.op === "rebuild");
  for (const [index, feature] of model.features.entries()) {
    try {
      const { id, command, bindings } = feature;
      const spec = lookup(command);
      if (spec.mode !== "feature" && spec.output !== "selection") invalid(command);
      const edit = externalEdits.get(id);
      const readsFile = spec.fields.some(field => field.type === "file");
      if (edit && (!readsFile || index > cursor || feature.suppressed)) invalid(id);
      const file = readsFile ? importAsset(feature, options, edit) : null;
      const { inputs } = feature;
      feature.dependencies = dependencies(spec, inputs, feature.overrides);
      const parents = feature.dependencies.features;
      for (const ref of parents) if (!signatures.has(ref)) missing("feature", ref);
      for (const parameter of feature.dependencies.parameters)
        if (!Object.hasOwn(model.values, parameter))
          throw Object.assign(localizedError("参数不存在", "Missing parameter", ": " + parameter),
            { code: "PARAMETER_MISSING", details: { parameter } });
      const overrides = values(feature.overrides ?? [], model.values);
      checkDimensions(feature, currentFeatures, overrides);
      const resolved = values(effectiveInputs(feature), model.values);
      feature.blockedBy = parents.filter(ref => !objects.has(ref));
      if (command === "assembly.compose" && feature.blockedBy.length &&
          operations.some(op => op.id === id && ["replace_member", "make_independent", "upsert"].includes(op.op)))
        missing("feature", feature.blockedBy[0]);
      signatures.set(id, null);
      feature.deferred = index > cursor;
      if (feature.deferred || feature.suppressed || feature.blockedBy.length) continue;
      const signature = () => hash(JSON.stringify([cad.version, command, resolved, bindings, feature.asset,
        parents.map(ref => signatures.get(ref)), ...(overrides.length ? [overrides] : []),
        ...(layouts.get(command) === "locations" ? [inputs.points] : [])]));
      const key = signature();
      const cache = "features/cache/" + key + ".smp";
      const previousFeature = prior.get(id);
      const changed = previousFeature?.uid !== feature.uid || previousFeature.fingerprint !== key;
      const tracked = feature.dependencies.links.some(link => link.ref &&
        link.path.reduce((v, key) => v[key], inputs[link.field])?.kind);
      const replay = full || history.has(id) && parents.length > 0 || needsHistory(inputs) ||
        command === "assembly.compose" && !previousFeature?.kinematics ||
        changed && (isDrill(command) || tracked || spec.output === "selection");
      const folder = base?.run ? join(base.folder, "..") : base?.folder;
      const shared = !replay && !history.has(id) && !feature.evolution?.length && options.cache?.get(key);
      const cached = !shared && !replay && folder && fileBytes(join(folder, cache));
      const unchanged = !replay && !changed;
      let output = shared;
      function rebuildSeed(patch) {
        const steps = seedSteps(feature, currentFeatures);
        const results = new Map();
        const local = { ...objects, get: id => results.get(id) ?? objects.get(id) };
        for (const step of steps) {
          const inputs = values(effectiveInputs(step), model.values);
          const args = step === steps[0] ? { ...inputs, ...patch } : inputs;
          const shape = executeCommand(lookup(step.command), args, { feature: { ...step }, objects: local,
            bindings: structuredClone(step.bindings), overrides: values(step.overrides ?? [], model.values) });
          results.set(step.id, shape);
        }
        return results.get(steps.at(-1).id);
      }
      function materialize() {
        if (output) return output;
        if (!cached) feature.evolution = [];
        output = cached ? cad.fromSmp(cached) : executeCommand(spec, resolved, { feature, objects, bindings,
          overrides, rebuildSeed, trace: objects.trace, evolution: feature.evolution, file: () => file });
        if (output instanceof cad.Part && (!output.isValid() || !(output.volume > 0)))
          throw Object.assign(localizedError("特征生成的实体无效", "Feature produced an invalid solid"),
            { code: "GEOMETRY_OPERATION_FAILED", details: { command, inputs: resolved } });
        if (!replay && options.cache && output instanceof cad.Part) options.cache.set(signature(), output);
        return output;
      }
      if (shared || cached || unchanged && previousFeature.output !== "Part") {
        if (unchanged && previousFeature.solution) feature.solution = previousFeature.solution;
        if (unchanged && previousFeature.kinematics) feature.kinematics = previousFeature.kinematics;
        reusedFeatureIds.push(id);
        feature.output = previousFeature?.fingerprint === key ? previousFeature.output : "Part";
        if (cached) materials?.set(cache, cached);
      } else {
        const value = materialize();
        rebuiltFeatureIds.push(id);
        feature.output = Array.isArray(value) ? value.map(item => item.constructor.name) : value.datum ?? value.constructor.name;
        if (value instanceof cad.Part) {
          if (materials) materials.set("features/cache/" + signature() + ".smp", saveShape(value));
          checkpoint?.(presentation(value, feature.name), feature.name, command);
        }
      }
      if (feature.external && !feature.external.bodies) {
        feature.external = { ...feature.external, bodies: externalBodies(materialize(), feature.external.stepSha256) };
        external.push(externalReview(previousFeature, feature, folder, materialize(), edit));
      }
      feature.outputs = outputIdentity(feature, currentFeatures);
      feature.fingerprint = signature();
      signatures.set(id, feature.fingerprint);
      results.set(id, materialize);
    } catch (error) {
      const failure = featureError(error, feature, index);
      for (const other of model.features.slice(index + 1)) {
        try { other.dependencies = dependencies(lookup(other.command), other.inputs, other.overrides); }
        catch { continue; }
      }
      const graph = designGraph(model, "feature:" + feature.id);
      if (external.length) failure.details.external = affectedFeatures(external, model.features);
      Object.assign(failure.details, { uid: feature.uid, upstream: graph.upstream, downstream: graph.downstream,
        parameters: Object.fromEntries((feature.dependencies?.parameters ?? []).map(id => [id, model.values[id]])) });
      if (feature.dependencies)
        failure.details.issue = featureIssue(failure, model, previous, index, objects, graph, operations);
      throw failure;
    }
  }
  const available = model.features.filter(item => objects.has(item.id) && lookup(item.command).output !== "selection");
  const selected = model.rollback ?? model.active;
  model.output = available.some(item => item.id === selected) ? selected : available.at(-1)?.id ?? (model.baseRevision ? "base" : undefined);
  model.objects = documentObjects(model, original?.state, previous, objects);
  model.objects = applyProperties(model, operations);
  const structure = assemblyStructure(model);
  if (structure) model.assembly = structure;
  const blocked = model.features.filter(f => !f.deferred && !f.suppressed && f.blockedBy.length)
    .map(f => ({ id: f.id, name: f.name, blockedBy: f.blockedBy }));
  const edits = operations.filter(op => op.op === "repair" || op.op === "set_dimension").map(op => {
    const { id, field, path, instance, value } = op;
    const owner = currentFeatures.get(id);
    const old = prior.get(id);
    const members = [owner, old].map(f => f?.instances ?? f?.outputs);
    const memberIndex = instance && members.map(list => list?.findIndex(m => m.uid === instance)).find(i => i >= 0);
    const target = { id, name: owner?.name ?? old?.name ?? id, field, ...(path?.length && { path }),
      ...(instance && { instance, memberIndex }) };
    if (op.op === "set_dimension") return { ...target, op: op.op, value };
    const source = typeof value === "string" ? value : value?.ref;
    return { ...target, op: op.op, source, kind: value?.kind, index: value?.index ?? value?.item, parameter: value?.parameter };
  });
  return { model, objects, featureChanges: { rebuiltFeatureIds, reusedFeatureIds, blocked, edits,
    ...(external.length && { external: affectedFeatures(external, model.features) }) } };
}

export function editDirectMetadata(state, shape, operations) {
  validate(operations, featureOperationsSchema, "operations");
  const model = directModel(state);
  model.objects = model.objects.map(item => {
    model.properties[item.id] = item.properties;
    return { ...item, properties: {} };
  });
  model.objects = applyProperties(model, operations);
  const result = directProperties(shape, model.objects, true);
  return { shape: result, properties: state.parts ? undefined : model.objects[0].properties };
}

export function editFeatures(options) {
  validate(options.operations, featureOperationsSchema, "operations");
  const { model, objects, featureChanges } = evaluate({ ...options, requests: options.requests ?? [] });
  if (!model.output) throw localizedError("请保留至少一个可用的几何特征", "Keep at least one available geometry feature");
  const active = model.features.find(item => item.id === model.output);
  const output = objects.get(model.output);
  const members = model.objects.filter(item => item.ref === model.output);
  const shape = presentation(output, members[0]?.name ?? active?.name ?? "base", members);
  featureChanges.lifecycle = lifecycle(options.base?.state.featureModel, model);
  featureChanges.topology = topologyChanges(options.base?.state.featureModel, model);
  const state = { featureModel: model };
  const scene = options.scene ? scenePreview(designContext(state, rebuiltView(options.base?.state, state, options.scene)), objects, true) : undefined;
  return { shape, featureModel: model, featureChanges, scene, objects };
}

export function readScene(options, context) {
  const { state, folder } = options.base;
  const output = state.featureModel?.output ?? "base";
  const visible = context.objects.filter(o => context.shown.includes(o.id) && !o.selection);
  if (state.metrics.solidCount && visible.some(o => o.ref === output && o.type === "Part")) {
    const saved = options.current ?? readShape(readFileSync(join(folder, "model.smp")), "model.smp", state.parts, state.entities);
    const bodies = saved.parts?.map(part => part.shape) ?? saved;
    const intermediate = visible.some(o => o.ref !== output) && evaluate({ ...options, operations: [], requests: [] }).objects;
    return scenePreview(context, { get: ref => ref === output ? bodies : intermediate.get(ref) });
  }
  const { objects } = evaluate({ ...options, operations: [], requests: [] });
  return scenePreview(context, objects);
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
  return queryObjects(requests, objects, model, { directory, withData, files });
}

export function queryObjects(requests, objects, model, output) {
  return requests.map(({ command, inputs }) => {
    const spec = lookup(command);
    if (spec.mode === "feature" || !output && spec.mode !== "query") invalid(command);
    const result = executeCommand(spec, values(inputs, model.values), { objects, bindings: {} });
    if (spec.mode === "query") return { command, value: spec.output === "selection" ? selection(result) : result };
    const { directory, files, withData } = output;
    const sources = spec.output === "step" ? externalOrigins(model, obj => [inputs.bodies].flat().some(input =>
      typeof input === "string" ? input === "@" + obj.ref : input.ref === obj.ref &&
      (input.object == null || input.object === obj.id) && (input.item == null || input.item === obj.item))) : [];
    const bytes = Buffer.from(spec.output === "png" ? result.data : sources.length ? stepProvenance(result, sources) : result);
    const name = command + "-" + randomUUID() + "." + spec.output;
    const file = "exports/" + name;
    const path = inside(directory, file);
    files.set(path, bytes);
    return { command, name, file, path, bytes: bytes.length, ...(sources.length && { sources }),
      ...(withData ? { data: bytes.toString("base64") } : {}) };
  });
}
