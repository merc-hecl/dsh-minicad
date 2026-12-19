import { checksSchema, measurementsSchema, object, text } from "./cad-schema.js";
import { localizedError } from "./errors.js";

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
    object({ op: { const: "requirement" }, id: text, name: text, source: text, target: { ...text, description: "Object UID, object:<uid>, part:<id> or feature ID. Omit for the whole output." },
      check: { anyOf: [object({ measurement: measurementsSchema.items }), ...checksSchema.items.anyOf],
        description: "Save a live measurement. Optional limits report deviations without blocking edits." } }, ["op", "id", "check"]),
    byId("remove_requirement"),
    object({ op: { const: "properties" }, object: { ...text, description: "Object ID from cad_document.objects, part:<id>, or graph key or UID of an object, feature, component or parameter." },
      properties: { ...properties, description: "Patch fields by key. Use null to remove an override. name, material and code are nonempty strings. Example: {name:'Guide',material:'40Cr',code:'GR-01'}." } }),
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
export function readFeatureOperations(op) {
  const schemas = featureOperationsSchema.items.anyOf;
  const operations = schemas.map(schema => schema.properties.op.const);
  if (op === undefined) return { operations };
  const schema = schemas[operations.indexOf(op)];
  if (!schema) throw Object.assign(localizedError("未知特征操作", "Unknown feature operation", ": " + op),
    { code: "UNKNOWN_FEATURE_OPERATION", details: { operations } });
  return { op, schema };
}
export const requestsSchema = { type: "array", minItems: 1, items: object(call) };
export const batchSchema = object({
  cases: { type: "array", minItems: 1, items: object({ id: text, parameters: properties, operations: featureOperationsSchema }, []) },
  requests: requestsSchema, checks: checksSchema, measurements: measurementsSchema,
}, ["cases"]);
export const featurePanelSchema = {
  type: "array", minItems: 1, items: object(setParameter(object({ parameter: text }))),
};
