import { localizedError } from "./errors.js";

const positives = new Set("length width radius majorRadius minorRadius outerRadius depth sinkRadius boreRadius boreDepth rx ry size tolerance step length2".split(" "));
const positiveCounts = new Set(["count", "xCount", "yCount", "stripes"]);
const ranges = {
  sides: { min: 3, integer: true }, index: { min: 0, integer: true }, kFactor: { min: 0, max: 1 }, fraction: { exclusiveMin: 0, max: 1 },
  topRadius: { min: 0 }, bottomRadius: { min: 0 }, innerRadius: { min: 0 }, endRadius: { min: 0 }, topLength: { min: 0 }, fillet: { min: 0 },
};

export function numericRules(command, key) {
  if (positiveCounts.has(key)) return { min: command === "deform.lattice" ? 2 : 1, integer: true };
  if (positives.has(key) && !["curve.radiusArc", "deform.bend"].includes(command)) return { exclusiveMin: 0 };
  if (Object.hasOwn(ranges, key)) return ranges[key];
  if (key === "height" && (command.startsWith("sketch.") || command.startsWith("part.") && !/extrude|tapered/.test(command))) return { exclusiveMin: 0 };
  if (key === "distance" && command.includes(".chamfer")) return { exclusiveMin: 0 };
  if (["height", "thickness", "wallThickness", "factor", "radius"].includes(key)) return { nonzero: true };
}

export function validDimension(field, value) {
  return Number.isFinite(value) && (!(field.integer || field.type === "int" || field.type === "integer") || Number.isInteger(value)) &&
    !(value < field.min || value > field.max || value <= field.exclusiveMin || value >= field.exclusiveMax) &&
    (!field.nonzero || value !== 0);
}

export function intersectLimits(field, rules) {
  for (const key of ["min", "exclusiveMin"])
    if (rules[key] != null) field[key] = Math.max(field[key] ?? -Infinity, rules[key]);
  for (const key of ["max", "exclusiveMax"])
    if (rules[key] != null) field[key] = Math.min(field[key] ?? Infinity, rules[key]);
  if (rules.integer) field.integer = true;
  if (rules.nonzero) field.nonzero = true;
}

export function dimensionFields(parameters, panel, features) {
  const fields = new Map(panel.map(field => [field.id, { ...field }]));
  for (const { id, constraints } of parameters) {
    if (!constraints) continue;
    const field = fields.get(id) ?? { id };
    intersectLimits(field, constraints);
    fields.set(id, field);
  }
  for (const feature of features) {
    if (feature.suppressed || feature.deferred || feature.blockedBy?.length) continue;
    for (const [key, input] of Object.entries(feature.inputs)) {
      const id = input?.parameter;
      if (!id) continue;
      const rules = numericRules(feature.command, key);
      if (!rules) continue;
      const field = fields.get(id) ?? { id };
      intersectLimits(field, rules);
      fields.set(id, field);
    }
  }
  return [...fields.values()];
}

export function requireDimensions(fields, values) {
  for (const field of fields) {
    const { id, label, integer, nonzero, min, max, exclusiveMin, exclusiveMax } = field;
    if (!Object.hasOwn(values, id) || validDimension(field, values[id])) continue;
    const positive = exclusiveMin === 0 || integer && min === 1;
    const zh = integer ? positive ? "正整数" : "整数" : positive ? "正数" : "数值";
    const en = integer ? positive ? "a positive integer" : "an integer" : positive ? "a positive number" : "a number";
    const bounds = [min != null && "≥ " + min, max != null && "≤ " + max, exclusiveMin != null && "> " + exclusiveMin,
      exclusiveMax != null && "< " + exclusiveMax, nonzero && "≠ 0"].filter(Boolean).join(", ");
    throw Object.assign(localizedError(`${label?.zh ?? id}必须为${zh}`, `${label?.en ?? id} must be ${en}`, bounds && " (" + bounds + ")"),
      { code: "INVALID_PARAMETER_VALUE", details: { parameter: id, value: values[id], constraints: field } });
  }
}
