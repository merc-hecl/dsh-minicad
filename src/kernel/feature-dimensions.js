import { dimensionSource, drillFields, effectiveDimensions, effectiveInputs, equalGroup, isDrill, isPattern, layouts } from "../shared/feature-dimensions.js";
import { constrained } from "../shared/sketch.js";
import { validDimension } from "../shared/dimensions.js";
import { localizedError } from "../shared/errors.js";
import { lookup } from "./commands.js";

function dimensionFields(source) {
  if (!source) return [];
  if (constrained(source.command)) return source.inputs.drawing.constraints.filter(c => c.value !== undefined)
    .map(c => ({ key: c.id, type: "number", kind: c.kind, unit: "mm", input: c.value,
      ...(["radius", "diameter", "distance"].includes(c.kind) && { exclusiveMin: 0 }) }));
  const spec = lookup(source.command);
  if (isPattern(source.command) || !["part", "sketch", "surface", "wire", "edge"].includes(spec.output)) return [];
  const drill = isDrill(source.command);
  return spec.fields.filter(f => ["number", "int"].includes(f.type) &&
    (!drill || drillFields.includes(f.key)) && (source.inputs[f.key] != null || drill && ["x", "y"].includes(f.key)))
    .map(f => ({ ...f, input: source.inputs[f.key] ?? 0 }));
}

export function setDimension(feature, change) {
  const { field, instance, value } = change;
  const sketch = constrained(feature.command);
  if (instance && !sketch && !layouts.has(feature.command))
    throw localizedError("该特征没有阵列实例", "Feature has no pattern instances");
  const members = isDrill(feature.command) ? feature.instances : feature.outputs;
  if (value !== null && instance && !sketch && !members?.some(m => m.uid === instance))
    throw Object.assign(localizedError("阵列实例已失效", "Pattern instance unavailable"),
      { code: "INSTANCE_MISSING", details: { featureId: feature.id, instance } });
  const previous = feature.overrides ?? [];
  const next = previous.filter(d => d.field !== field || d.instance !== instance);
  if (value !== null) next.push({ field, ...(instance && { instance }), value });
  else if (next.length === previous.length) throw localizedError("未找到局部尺寸", "No override to restore", ": " + field);
  feature.overrides = next;
}

export function checkDimensions(feature, features, overrides) {
  if (!overrides.length) return;
  const source = dimensionSource(feature, features);
  const fields = dimensionFields(source);
  for (const { field, value, instance } of overrides) {
    const spec = fields.find(f => f.key === field);
    if (instance && constrained(feature.command) && !equalGroup(feature.inputs.drawing, field)?.curves.includes(instance))
      throw Object.assign(localizedError("草图等长或等径关系已失效", "Sketch equality group unavailable"),
        { code: "INSTANCE_MISSING", details: { instance, field } });
    if (spec && validDimension(spec, value)) continue;
    throw Object.assign(localizedError("尺寸不存在或数值超出范围", "Missing dimension or invalid value", ": " + field),
      { code: "INVALID_FEATURE_DIMENSION", details: { field, value, instance, available: fields.map(f => f.key) } });
  }
}

export function traceDimensions(feature, source, instance, sketch, parameters) {
  const group = effectiveDimensions(feature);
  const local = effectiveDimensions(feature, instance?.uid ?? sketch?.curve.id);
  const resolved = input => input?.parameter ? parameters[input.parameter] : input;
  const base = effectiveInputs(source);
  const result = [];
  for (const { key, type, unit, kind, input } of dimensionFields(source)) {
    if (sketch && !sketch.fields.includes(key)) continue;
    const uid = instance?.uid ?? (sketch?.group?.field === key ? sketch.curve.id : undefined);
    const original = feature === source ? input : base[key] ?? input;
    const shared = group[key] ?? original;
    const current = local[key] ?? original;
    const overridden = feature.overrides?.some(d => d.field === key && d.instance === uid) ?? false;
    const count = instance?.count ?? sketch?.group?.curves.length;
    const exceptions = feature.overrides?.filter(d => d.instance && d.field === key).length ?? 0;
    result.push({ id: feature.id, field: key, kind: kind ?? key, type, unit,
      value: resolved(current), binding: current?.parameter, overridden,
      base: resolved(original), parameter: original?.parameter,
      ...(uid && { instance: uid, group: { value: resolved(shared), binding: shared?.parameter,
        overridden: Object.hasOwn(group, key), inherited: count - exceptions, exceptions } }) });
  }
  return result;
}
