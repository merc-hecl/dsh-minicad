import { localizedError } from "../shared/errors.js";

function targets(measurement, shape, model) {
  const ids = new Set();
  function visit(value) {
    if (!value || typeof value !== "object") return;
    if (value.part) ids.add(value.part);
    for (const item of Object.values(value)) visit(item);
  }
  visit(measurement);
  if (["clearance", "interference_volume"].includes(measurement.kind)) {
    ids.add(measurement.from);
    ids.add(measurement.to);
  }
  return [...ids].map(id => {
    const part = shape.parts?.find(p => p.id === id);
    const output = model?.objects.find(o => o.partId === id);
    return { id, name: part?.name, path: output?.path, code: part?.properties?.code, parameterIds: output?.parameterIds };
  });
}

export function inspectionSummary(items) {
  const list = status => items.filter(i => i.status === status).map(i => i.id);
  return { total: items.length, passed: list("passed").length, failed: list("failed"), unresolved: list("unresolved"),
    errors: list("error"), accepted: items.length > 0 && items.every(i => i.status === "passed") };
}

export function inspectDesign(api, shape, base, operations, featureModel, scope, revision) {
  const checks = new Map(base?.inspection?.items.map(({ id, check, topology }) => [id, { check, topology }]));
  const feedback = [...base?.inspection?.feedback ?? []];
  for (const item of operations ?? []) {
    if (item.op === "set_check") checks.set(item.id, { check: item.check });
    if (item.op === "remove_check" && !checks.delete(item.id))
      throw localizedError("检查项不存在", "Unknown inspection", ": " + item.id);
    if (item.op === "feedback") {
      if (!base) throw localizedError("请先保存待测模型", "Save a model before recording feedback");
      if (!item.text.trim()) throw localizedError("请输入实测反馈", "Enter an observation");
      feedback.push({ modelFile: base.modelFile, revision: base.revision, text: item.text.trim() });
    }
  }
  if (!checks.size && !feedback.length) return;
  const items = [...checks].map(([id, { check, topology: binding }]) => {
    const parts = targets(check.measurement, shape, featureModel);
    const info = { id, check, ...(parts.length && { parts }) };
    try {
      const missing = parts.find(p => p.name == null);
      if (missing) throw Object.assign(localizedError("零件引用已失效", "Part reference unavailable", ": " + missing.id),
        { code: "PART_MISSING" });
      const [result] = api.checkShape(shape, api.values([check], featureModel?.values), scope, revision, featureModel).results;
      const { value, unit, min, max, passed, topology, count, relation } = result;
      if (binding && binding !== topology)
        throw Object.assign(localizedError("原区域已移除，请重新选择", "Original region removed. Reselect geometry"),
          { code: "TOPOLOGY_MISSING" });
      const deviation = passed ? 0 : value - (min != null && value < min ? min : max);
      return { ...info, status: passed ? "passed" : "failed", value, unit, min, max, deviation,
        ...(relation && { relation }), ...(topology && { topology, count }) };
    } catch (error) {
      const unresolved = /^(PART_MISSING|STALE_GEOMETRY|GEOMETRY_REFERENCE|GEOMETRY_SELECTION|TOPOLOGY|PARAMETER_MISSING|REFERENCE_UNRESOLVED)/.test(error.code);
      return { ...info, status: unresolved ? "unresolved" : "error", code: error.code ?? "MEASUREMENT_FAILED",
        ...(binding && { topology: binding }),
        error: error.localized ?? { en: error.message, zh: error.message } };
    }
  });
  return { items, summary: inspectionSummary(items), feedback };
}
