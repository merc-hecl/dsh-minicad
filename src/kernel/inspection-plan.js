import { localizedError } from "../shared/errors.js";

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
    try {
      const [result] = api.checkShape(shape, api.values([check], featureModel?.values), scope, revision, featureModel).results;
      const { value, unit, min, max, passed, topology, count } = result;
      if (binding && binding !== topology)
        throw localizedError("原区域已移除，请重新选择", "Original region removed. Reselect geometry");
      return { id, check, status: passed ? "passed" : "failed", value, unit, min, max, ...(topology && { topology, count }) };
    } catch (error) {
      return { id, check, status: "unresolved", ...(binding && { topology: binding }),
        error: error.localized ?? { en: error.message, zh: error.message } };
    }
  });
  return { items, feedback };
}
