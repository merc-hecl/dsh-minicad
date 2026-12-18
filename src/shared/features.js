import { checksSchema, measurementsSchema, object, text } from "./cad-schema.js";

const bound = { type: "number" };
const constraints = object({
  min: bound, max: bound, exclusiveMin: bound, exclusiveMax: bound, integer: { type: "boolean" }, nonzero: { type: "boolean" },
}, []);
const properties = { type: "object", additionalProperties: true };
const setParameter = value => ({ op: { const: "set_parameter" }, id: text, value });
const byId = op => object({ op: { const: op }, id: text });
const inputs = { type: "object", properties: {}, additionalProperties: true };
const call = { command: text, inputs };

export const featureOperationsSchema = {
  type: "array", minItems: 1,
  items: { anyOf: [
    object({ ...setParameter({ anyOf: [{ type: "number" }, object({ expression: text })] }), constraints, unit: { type: "string" }, properties }, ["op", "id", "value"]),
    byId("remove_parameter"),
    object({ op: { const: "requirement" }, id: text, name: text, source: text, target: text, check: checksSchema.items }, ["op", "id", "check"]),
    byId("remove_requirement"),
    object({ op: { const: "properties" }, object: text, properties }),
    object({ op: { const: "upsert" }, id: text, name: text, before: text, component: text, ...call }, ["op", "id", "name", "command", "inputs"]),
    object({ op: { const: "component" }, id: text, name: text }),
    byId("remove_component"),
    object({ op: { const: "assign" }, id: text, component: text }),
    object({ op: { const: "rename" }, id: text, name: text }),
    object({ op: { const: "roll" }, id: text }, ["op"]),
    object({ op: { const: "repair" }, id: text, field: text, value: {} }),
    byId("remove_feature"),
    byId("activate"),
    byId("rebind"),
    object({ op: { const: "move" }, id: text, before: text }, ["op", "id"]),
    object({ op: { const: "suppress" }, id: text, suppressed: { type: "boolean" } }),
    object({ op: { const: "rebuild" } }),
  ] },
};
export const requestsSchema = { type: "array", minItems: 1, items: object(call) };
export const batchSchema = object({
  cases: { type: "array", minItems: 1, items: object({ id: text, parameters: properties, operations: featureOperationsSchema }, []) },
  requests: requestsSchema, checks: checksSchema, measurements: measurementsSchema,
}, ["cases"]);
export const featurePanelSchema = {
  type: "array", minItems: 1, items: object(setParameter(object({ parameter: text }))),
};
