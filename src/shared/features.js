import { object, profile, text } from "./cad-schema.js";

const setParameter = value => object({ op: { const: "set_parameter" }, id: text, value });
const remove = kind => object({ op: { const: "remove_" + kind }, id: text });

export const featureOperationsSchema = {
  type: "array", minItems: 1, maxItems: 200,
  items: { anyOf: [
    setParameter({ anyOf: [{ type: "number" }, object({ expression: text })] }),
    remove("parameter"),
    object({ op: { const: "set_sketch" }, id: text, profile }),
    remove("sketch"),
    object({
      op: { const: "upsert" }, id: text, name: text, before: text,
      operation: { type: "object", properties: { op: text }, required: ["op"], additionalProperties: true,
        description: "One standalone cad_edit operation. Use {sketch:'id'} in place of a profile and {parameter:'id'} for numbers. Use geometric selectors instead of revision IDs." },
    }, ["op", "id", "name", "operation"]),
    remove("feature"),
  ] },
};

export const featurePanelSchema = {
  type: "array", minItems: 1, maxItems: 200, items: setParameter(object({ parameter: text })),
};
