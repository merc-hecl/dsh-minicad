import { designObjects } from "./design.js";
import { object, text } from "./cad-schema.js";

const ids = { type: "array", minItems: 1, items: text };
export const handoffSchema = object({
  action: { type: "string", enum: ["review", "issue"] },
  scope: { type: "string", enum: ["product", "all"] },
  checks: ids, reports: ids, drawings: ids, approval: text,
  language: { type: "string", enum: ["zh", "en"] },
}, ["action"]);

export function deliveryParts(state) {
  if (!state) return [];
  if (state.parts?.length) return state.parts;
  const item = designObjects(state).find(o => o.ref === (state.featureModel?.output ?? "base"));
  const { sizeX, sizeY, sizeZ, volume } = state.metrics;
  return [{ name: item?.name ?? state.entities?.[0]?.name, properties: item?.properties, size: [sizeX, sizeY, sizeZ], volume }];
}

export function productSummary(state) {
  const parts = deliveryParts(state);
  const product = parts.filter(p => !p.properties?.reference);
  const volume = product.length && product.every(p => Number.isFinite(p.volume))
    ? product.reduce((sum, part) => sum + part.volume, 0) : null;
  const size = product.length < 2 ? product[0]?.size : [0, 1, 2].map(axis =>
    Math.max(...product.map(p => p.center[axis] + p.size[axis] / 2)) -
    Math.min(...product.map(p => p.center[axis] - p.size[axis] / 2)));
  return { count: product.length, references: parts.length - product.length, volume, size };
}
