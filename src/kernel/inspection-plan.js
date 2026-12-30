import { localizedError } from "../shared/errors.js";

export function inspectDesign(api, shape, base, operations, parameters, scope, revision) {
  const checks = new Map(base?.inspection?.items.map(({ id, check }) => [id, check]));
  const feedback = [...base?.inspection?.feedback ?? []];
  for (const item of operations ?? []) {
    if (item.op === "set_check") checks.set(item.id, item.check);
    if (item.op === "remove_check" && !checks.delete(item.id))
      throw localizedError("检查项不存在", "Unknown inspection", ": " + item.id);
    if (item.op === "feedback") {
      if (!base) throw localizedError("请先保存待测模型", "Save a model before recording feedback");
      if (!item.text.trim()) throw localizedError("请输入实测反馈", "Enter an observation");
      feedback.push({ modelFile: base.modelFile, revision: base.revision, text: item.text.trim() });
    }
  }
  if (!checks.size && !feedback.length) return;
  const items = [...checks].map(([id, check]) => {
    try {
      const [result] = api.checkShape(shape, api.values([check], parameters), scope, revision).results;
      const { value, unit, min, max, passed } = result;
      return { id, check, status: passed ? "passed" : "failed", value, unit, min, max };
    } catch (error) {
      return { id, check, status: "unresolved", error: error.localized ?? { en: error.message, zh: error.message } };
    }
  });
  return { items, feedback };
}
