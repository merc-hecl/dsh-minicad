import { checksSchema, measurementsSchema, object, text, reference } from "./cad-schema.js";
import { motionFields } from "./relationships.js";
import { localizedError } from "./errors.js";

const properties = { type: "object", additionalProperties: true };
const setParameter = value => ({ op: { const: "set_parameter" }, id: text, value });
const byId = op => object({ op: { const: op }, id: text });
const inputs = { type: "object", properties: {}, additionalProperties: true,
  description: "Command fields from cad_command_schema. A face or edge input accepts {ref,kind,index,scope} with a zero-based index and scope single (default) or region for all descendants. Use @id for a saved selection." };
const call = { command: text, inputs };
const coordinates = { type: "array", minItems: 3, maxItems: 3, items: { anyOf: [{ type: "number" }, object({ parameter: text })] } };
const datum = { anyOf: [
  object({ origin: coordinates, axis: coordinates }),
  object({ face: { type: "integer", minimum: 0 }, path: { type: "array", items: text, minItems: 1 } }, ["face"]),
], description: "Local origin and direction, or a zero-based planar/cylindrical face index on the source part. For a subassembly include path to the leaf." };
const mateEnds = { id: text, parent: text, child: text };
const target = coordinates.items;
const mate = { anyOf: [
  object({ ...mateEnds, kind: { const: "fixed" } }, ["id", "kind", "child"]),
  object({ ...mateEnds, kind: { type: "string", enum: ["flush", "align", "coaxial"] }, base: datum, follower: datum, flip: { type: "boolean" } },
    ["id", "kind", "parent", "child", "base", "follower"]),
  object({ ...mateEnds, kind: { type: "string", enum: ["offset", "angle"] }, base: datum, follower: datum, value: target, flip: { type: "boolean" } },
    ["id", "kind", "parent", "child", "base", "follower", "value"]),
  object({ ...mateEnds, kind: { type: "string", enum: ["revolute", "slider"] }, base: datum, value: target,
    limits: object({ min: target, max: target }) }, ["id", "kind", "parent", "child", "base", "value"]),
], description: "Use slot IDs for parent and child. Omit parent on fixed to ground. base is local to parent, follower to child. Flush/offset oppose normals, align/coaxial match them. flip reverses the follower. Angle and revolute use degrees. Offset along base normal and slider use mm. Joint value is relative to the unsolved placement." };
export const assemblyMates = { type: "array", maxItems: 300, items: mate };
export const assemblyMembers = { type: "array", minItems: 1, maxItems: 100,
  items: object({
    id: { ...text, description: "Stable slot ID unique within this assembly. Keep on move, reorder and replacement." },
    ref: { ...text, description: "ID of an earlier Part feature or assembly.compose definition, without @." },
    name: text, translation: { ...coordinates, description: "Parent-frame translation in mm after rotation." },
    rotation: { ...coordinates, description: "Degrees about local origin, in X then Y then Z order." },
  }, ["id", "ref"]) };
export const isMetadataEdit = item => ["set_check", "remove_check", "feedback", "set_drawing", "remove_drawing"].includes(item?.op);

export const featureOperationsSchema = {
  type: "array", minItems: 1,
  items: { anyOf: [
    object({ ...setParameter({ anyOf: [{ type: "number" }, object({ expression: text })] }), unit: { type: "string" }, properties }, ["op", "id", "value"]),
    object({ op: { const: "set_dimension" }, id: text,
      field: { ...text, description: "Numeric field from cad_trace.dimensions, or a sketch dimension constraint ID." },
      instance: { ...text, description: "Use dimensions[].instance from cad_trace (pattern UID or equal sketch curve ID). Omit for the whole group or single feature. set_parameter edits the shared source." },
      value: { anyOf: [{ type: "number" }, object({ parameter: text }), { type: "null" }],
        description: "Override with a number or a parameter binding. Null restores inheritance at the chosen scope." },
    }, ["op", "id", "field", "value"]),
    byId("remove_parameter"),
    object({ op: { const: "set_check" }, id: text, check: checksSchema.items }),
    byId("remove_check"),
    object({ op: { const: "set_drawing" }, id: text, title: text, part: text }, ["op", "id"]),
    byId("remove_drawing"),
    object({ op: { const: "feedback" }, text }),
    object({ op: { const: "properties" }, object: { ...text, description: "Object ID from cad_document.objects, part:<id>, or graph key or UID of an object, feature, component or parameter." },
      properties: { ...properties, description: "Patch fields by key. Use null to remove an override. name, material and code are nonempty strings. On a part, reference:true keeps it available for fit checks but excludes it from default STEP/STL exports. Use basis on a parameter to record where a value came from." } }),
    object({ op: { const: "upsert" }, id: text, name: text, before: text, component: text, ...call }, ["op", "id", "name", "command", "inputs"]),
    object({ op: { const: "set_mate" }, id: text, mate }),
    object({ op: { const: "remove_mate" }, id: text, mateId: text }),
    object({ op: { const: "set_pose" }, id: text, mateId: text, value: target }),
    object({ op: { const: "replace_member" }, id: text, member: text,
      ref: { ...text, description: "Replace this slot in every use of assembly id. Preserve its name and pose." } }),
    object({ op: { const: "make_independent" }, id: text, member: text,
      newId: { ...text, description: "New definition ID. Copies the part history and parameters. For a subassembly, copies its slots and keeps child definitions shared." },
      code: text, name: text }, ["op", "id", "member", "newId", "code"]),
    object({ op: { const: "update_external" }, id: text,
      file: { ...text, description: "Reload a files.stepImport or files.solidcraft feature from this project file, including a new version at the same path." },
      expectedSha256: { ...text, description: "With file, require the exact source digest from review.external in a previous preview." },
      parameters: { type: "array", minItems: 1, items: object({ name: text, expression: text }),
        description: "Edit user parameters of the archived .sc document, e.g. [{name:'width',expression:'75 mm'}]. Supply file or parameters." },
      writeBack: { type: "boolean", description: "With parameters only. Replace the unchanged project .sc in resources/ or references/ on successful commit." },
    }, ["op", "id"]),
    object({ op: { const: "component" }, id: text, name: text }),
    byId("remove_component"),
    object({ op: { const: "assign" }, id: text, component: text }),
    object({ op: { const: "rename" }, id: text, name: text }),
    object({ op: { const: "roll" }, id: text }, ["op"]),
    object({ op: { const: "repair" }, id: text, field: text,
      path: { type: "array", items: { anyOf: [text, { type: "integer", minimum: 0 }] },
        description: "Path within field, e.g. [1] for the second reference in edges. Omit to replace the full input." },
      value: {} }, ["op", "id", "field", "value"]),
    byId("remove_feature"),
    byId("activate"),
    byId("rebind"),
    object({ op: { const: "move" }, id: text, before: text }, ["op", "id"]),
    object({ op: { const: "suppress" }, id: text, suppressed: { type: "boolean" } }),
    object({ op: { const: "rebuild" } }),
  ] },
};
export const repairsSchema = {
  type: "array", minItems: 1, items: { anyOf: featureOperationsSchema.items.anyOf.filter(schema =>
    ["repair", "set_dimension", "move", "set_parameter"].includes(schema.properties.op.const)) },
};

export function withRepairs(request, repairs) {
  const { method, args } = request;
  const key = method === "execute" ? "operations" : "repairs";
  return { method, args: { ...args, [key]: [...(args[key] ?? []), ...repairs] } };
}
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
  report: text, pairs: motionFields.pairs, tolerance: motionFields.tolerance,
  queries: { type: "array", minItems: 1, items: object({
    kind: { type: "string", enum: ["faces", "edges", "solids", "holes", "vertices"] }, selector: reference,
  }, ["kind"]) },
}, ["cases"]);
export const featurePanelSchema = {
  type: "array", minItems: 1, items: object(setParameter(object({ parameter: text }))),
};
