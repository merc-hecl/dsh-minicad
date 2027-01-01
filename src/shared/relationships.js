import { object, text } from "./cad-schema.js";

const jsonObject = { type: "object", additionalProperties: true };
const scalar = { type: "number" };
const vector = { type: "array", items: scalar, minItems: 3, maxItems: 3 };
const entity = object({ kind: text, id: text });
const endpoint = object({ role: text, entity });

export const relationshipDefinition = object({
  id: text,
  kind: text,
  endpoints: { type: "array", items: endpoint, minItems: 1, maxItems: 100 },
  parameters: jsonObject,
});

const relationshipUpdate = object({ op: { const: "update" }, id: text, values: jsonObject });
export const relationshipUpdatesSchema = { type: "array", minItems: 1, maxItems: 100, items: relationshipUpdate };

export const relationshipOperationsSchema = {
  type: "array", minItems: 1, maxItems: 100,
  items: { anyOf: [
    object({ op: { const: "define" }, relationship: relationshipDefinition }),
    relationshipUpdate,
    object({ op: { const: "remove" }, id: text }),
  ] },
};

const jointRoles = { parent: "part", child: "part" };
export const motionFields = {
  owner: { ...text, description: "Assembly definition ID. Defaults to the root assembly. Omit for direct-model joints." },
  mateId: { ...text, description: "ID of a revolute or slider mate or a direct model relationship." },
  from: scalar, to: scalar,
  intervals: { type: "integer", minimum: 1, maximum: 360, description: "Number of equal intervals, including both endpoints in the check." },
  pairs: { type: "array", minItems: 1, maxItems: 100, items: object({ from: text, to: text }) },
  tolerance: { type: "number", minimum: 0 },
};
export const motionRequired = ["mateId", "from", "to", "intervals"];

export function assemblyMobility(state) {
  const assembly = state?.featureModel?.assembly;
  if (assembly?.mobility) return { mobility: assembly.mobility, dof: assembly.dof };
  if (!state?.parts?.length) return {};
  const axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const endpoint = (r, role) => r.endpoints.find(e => e.role === role).entity.id;
  const incoming = new Map(state.relationships?.filter(r => !r.issue).map(r => [endpoint(r, "child"), r]));
  const mobility = state.parts.map(({ id, center }) => {
    const joint = incoming.get(id);
    if (!joint) return { path: [id], translations: axes, rotations: axes, pivot: center, dof: 6 };
    const { axis, limits, origin } = joint.parameters;
    const free = !limits || limits.min !== limits.max;
    const translations = free && joint.kind === "assembly.slider" ? [axis] : [];
    const rotations = free && joint.kind === "assembly.revolute" ? [axis] : [];
    return { path: [id], parent: [endpoint(joint, "parent")], translations, rotations,
      ...(origin && { pivot: origin }), dof: translations.length + rotations.length };
  });
  return { mobility, dof: mobility.reduce((sum, m) => sum + m.dof, 0) };
}

export const relationshipKinds = {
  "assembly.fixed": {
    description: "Bind two existing assembly members in their current relative placement. The child follows the parent when a joint upstream moves.",
    endpointKinds: jointRoles,
    parameters: object({}),
  },
  "assembly.revolute": {
    description: "Bind a child to rotate about an axis attached to its parent. Define at the current pose with origin and direction in world coordinates. An update sets an absolute angle, in degrees. A moved parent carries the axis and its child chain.",
    endpointKinds: jointRoles,
    parameters: object({ origin: vector, axis: vector, angle: scalar,
      limits: object({ min: scalar, max: scalar }) }, ["origin", "axis", "angle"]),
    values: object({ angle: scalar }),
  },
  "assembly.slider": {
    description: "Bind a child at the current distance in mm. Updates translate the child chain along a unit direction attached to the parent.",
    endpointKinds: jointRoles,
    parameters: object({ axis: vector, distance: scalar, limits: object({ min: scalar, max: scalar }) }, ["axis", "distance"]),
    values: object({ distance: scalar }),
  },
};
