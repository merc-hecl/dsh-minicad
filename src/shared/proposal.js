import { localizedError } from "./errors.js";

export function drivers(model) {
  return model?.parameters.filter(p => Number.isFinite(p.definition)) ?? [];
}

export function parameterEdits(values) {
  return Object.entries(values).map(([id, value]) => ({ op: "set_parameter", id, value }));
}

export function changedValues(model, values, locks) {
  const inputs = new Map(drivers(model).map(p => [p.id, p.value]));
  return Object.fromEntries(Object.entries(values).filter(([id, value]) => {
    if (!inputs.has(id) || !Number.isFinite(value))
      throw localizedError("无效的独立参数", "Invalid independent parameter", ": " + id);
    return !Object.hasOwn(locks, id) && inputs.get(id) !== value;
  }).sort(([a], [b]) => a.localeCompare(b)));
}

export function distinctOptions(model, options, locks) {
  const seen = new Set();
  const result = [];
  for (const option of options) {
    const values = changedValues(model, option.values, locks);
    const key = JSON.stringify(values);
    if (!Object.keys(values).length || seen.has(key)) continue;
    seen.add(key);
    result.push({ label: option.label, values });
  }
  return result;
}

export function requireLocks(model, locks) {
  const inputs = new Map(drivers(model).map(p => [p.id, p.value]));
  for (const [id, value] of Object.entries(locks ?? {}))
    if (inputs.get(id) !== value) throw localizedError("参数已锁定", "Locked parameter", ": " + id);
}

export function updateReview(model, view, patch) {
  const locks = { ...view.locks };
  let proposal = view.proposal;
  if (patch.lock) {
    const { id, locked } = patch.lock;
    const input = drivers(model).find(p => p.id === id);
    if (!input || typeof locked !== "boolean") throw localizedError("无效的锁定参数", "Invalid parameter lock");
    if (locked) locks[id] = input.value;
    else delete locks[id];
  }
  if (patch.review || proposal && patch.lock) {
    const review = patch.review;
    if (!proposal || review?.id !== proposal.id || review.version !== proposal.version)
      throw localizedError("提案已变更", "The proposal has changed");
    proposal = review.dismiss ? null : { ...proposal, version: proposal.version + 1,
      draft: changedValues(model, review.values ?? proposal.draft, locks) };
  }
  return { locks, proposal };
}
