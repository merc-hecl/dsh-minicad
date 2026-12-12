import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { operationSchema, profile, validate } from "../shared/cad-schema.js";
import { localizedError } from "../shared/errors.js";
import { featureOperationsSchema } from "../shared/features.js";
import { resolveParameters } from "./parameters.js";
import { editShape, readShape, saveShape, values } from "./model.js";
import { solidNames, setSolidNames } from "./naming.js";
import { fileBytes, jsonBytes } from "./files.js";

function missing(kind, id) {
  throw Object.assign(localizedError("设计引用不存在", "Missing design reference", ": " + kind + " " + id),
    { code: "FEATURE_REFERENCE_MISSING", details: { kind, id } });
}

function updateDefinitions(previous, operations) {
  validate(operations, featureOperationsSchema, "operations");
  const parameters = new Map(previous?.parameters.map(item => [item.id, item.definition]));
  const sketches = new Map(previous?.sketches.map(item => [item.id, item.profile]));
  const features = previous?.features.map(({ id, name, operation }) => ({ id, name, operation })) ?? [];
  for (const change of operations) {
    const { op, id } = change;
    if (op === "set_parameter") parameters.set(id, change.value);
    if (op === "set_sketch") sketches.set(id, change.profile);
    if (op === "remove_parameter" && !parameters.delete(id)) missing("parameter", id);
    if (op === "remove_sketch" && !sketches.delete(id)) missing("sketch", id);
    if (op !== "upsert" && op !== "remove_feature") continue;
    const index = features.findIndex(item => item.id === id);
    if (op === "remove_feature" && index < 0) missing("feature", id);
    if (index >= 0) features.splice(index, 1);
    if (op === "remove_feature") continue;
    let position = index < 0 ? features.length : index;
    if (change.before !== undefined) position = features.findIndex(item => item.id === change.before);
    if (position < 0) missing("feature", change.before);
    features.splice(position, 0, { id, name: change.name, operation: change.operation });
  }
  return { parameters: resolveParameters(parameters), sketches, features };
}

function parameterIds(data) {
  if (!data || typeof data !== "object") return [];
  if (typeof data.parameter === "string") return [data.parameter];
  return Object.values(data).flatMap(parameterIds);
}

function resolveFeature(operation, sketches, numbers) {
  const sketchIds = new Set();
  const resolved = values(operation, numbers);
  function expand(spec) {
    if (!spec || typeof spec.sketch !== "string" || Object.keys(spec).length !== 1) return spec;
    if (!sketches.has(spec.sketch)) missing("sketch", spec.sketch);
    sketchIds.add(spec.sketch);
    return sketches.get(spec.sketch);
  }
  for (const spec of [resolved, resolved.tool]) {
    if (spec?.profile) spec.profile = expand(spec.profile);
    if (Array.isArray(spec?.sections)) spec.sections = spec.sections.map(expand);
  }
  validate(resolved, operationSchema, "operation");
  if (resolved.part || ["add_part", "copy_part", "remove_part", "import"].includes(resolved.op) || resolved.tool?.shape === "import")
    throw localizedError("特征只支持独立零件，请先将外部文件导入为基础实体", "Features require a standalone part. Import external geometry as a base first");
  if ([resolved.faces, resolved.edges, resolved.target].some(item => typeof item === "string" || Array.isArray(item)))
    throw localizedError("可重建特征须使用几何筛选条件", "Rebuildable features require geometric selectors");
  return { resolved, sketchIds: [...sketchIds] };
}

function compile({ parameters, sketches, features }) {
  const numbers = Object.fromEntries(parameters.map(item => [item.id, item.value]));
  const profiles = new Map(), definitions = [];
  for (const [id, definition] of sketches) {
    const resolved = values(definition, numbers);
    validate(resolved, profile, "sketch." + id);
    profiles.set(id, resolved);
    definitions.push({ id, profile: definition, parameters: [...new Set(parameterIds(definition))] });
  }
  const steps = features.map((feature, index) => {
    try {
      const { resolved, sketchIds } = resolveFeature(feature.operation, profiles, numbers);
      const dependencies = { input: features[index - 1]?.id ?? null,
        parameters: [...new Set(parameterIds(feature.operation))], sketches: sketchIds };
      return { feature: { ...feature, dependencies }, resolved };
    } catch (error) {
      throw featureError(error, feature, index);
    }
  });
  return { numbers, steps, definitions };
}

function featureError(error, feature, index) {
  const description = feature.name + " (" + feature.id + ")";
  return Object.assign(localizedError("特征失败 " + description + "：" + (error.localized?.zh ?? error.message),
    "Feature failed " + description + ": " + (error.localized?.en ?? error.message)),
    { code: error.code ?? "FEATURE_FAILED", details: { ...error.details, featureId: feature.id },
      operationIndex: index, operation: feature.operation.op });
}

function commonPrefix(previous, steps) {
  if (!previous) return 0;
  const sketches = new Map(previous.sketches.map(item => [item.id, values(item.profile, previous.values)]));
  let index = 0;
  for (const { feature, resolved } of steps) {
    const prior = previous.features[index];
    if (prior?.id !== feature.id ||
        !isDeepStrictEqual(resolveFeature(prior.operation, sketches, previous.values).resolved, resolved)) break;
    index++;
  }
  return index;
}

function reusePrefix(base, current, steps, snapshot) {
  const count = commonPrefix(base?.state.featureModel, steps);
  if (!count) return null;
  const index = fileBytes(join(base.folder, "features/index.json"));
  if (!index) return null;
  const outputs = JSON.parse(index).slice(0, count).map(output =>
    ({ ...output, revision: output.revision ?? base.state.revision }));
  if (count === base.state.featureModel.features.length) return { shape: current, outputs };
  const last = outputs.at(-1);
  const folder = last.revision === base.state.revision ? base.folder : snapshot(last.revision).folder;
  const bytes = fileBytes(join(folder, last.final ? "model.smp" : "features/" + (count - 1) + ".smp"));
  if (!bytes) return null;
  return { shape: setSolidNames(readShape(bytes, "part.smp"), last.names), outputs };
}

export function editFeatures({ base, current, operations, checkpoint, materials, snapshot }) {
  if (base?.state.parts)
    throw localizedError("请选择独立零件进行特征建模", "Select a standalone part for feature modeling");
  const previous = base?.state.featureModel;
  const baseRevision = previous ? previous.baseRevision : base?.state.revision ?? 0;
  const { parameters, sketches, features } = updateDefinitions(previous, operations);
  const { numbers, steps, definitions } = compile({ parameters, sketches, features });
  const featureModel = { version: 1, baseRevision, parameters, values: numbers, sketches: definitions,
    features: steps.map(step => step.feature) };
  const reused = reusePrefix(base, current, steps, snapshot);
  const outputs = reused?.outputs ?? [];
  let shape = previous ? reused?.shape : current;
  if (!shape && baseRevision) {
    const original = snapshot(baseRevision);
    shape = readShape(fileBytes(join(original.folder, "model.smp")), "model.smp", undefined, original.state.entities);
  }
  const rebuiltFeatureIds = [];
  for (let index = outputs.length; index < steps.length; index++) {
    const { feature, resolved } = steps[index];
    try {
      if (!shape && (resolved.mode === "cut" || resolved.mode === "intersect"))
        throw localizedError("切除或求交前需要基础实体", "A cut or intersection requires an input solid");
      shape = editShape(shape, [resolved]);
      if (materials) {
        const final = index === steps.length - 1;
        if (!final) materials.set("features/" + index + ".smp", saveShape(shape));
        outputs.push({ final, names: solidNames(shape) });
      }
      checkpoint?.(shape, feature.name, resolved.op);
      rebuiltFeatureIds.push(feature.id);
    } catch (error) {
      throw featureError(error, feature, index);
    }
  }
  if (!shape) throw localizedError("请先定义实体特征", "Define a solid feature first");
  materials?.set("features/index.json", jsonBytes(outputs));
  return { shape, featureModel, featureChanges: { rebuiltFeatureIds } };
}
