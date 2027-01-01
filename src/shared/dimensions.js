import { localizedError } from "./errors.js";

const positives = new Set("length width radius diameter boreDiameter sinkDiameter majorRadius minorRadius outerRadius depth sinkRadius boreRadius boreDepth rx ry size tolerance step length2".split(" "));
const positiveCounts = new Set(["count", "xCount", "yCount", "stripes"]);
const ranges = {
  sides: { min: 3, integer: true }, index: { min: 0, integer: true }, kFactor: { min: 0, max: 1 }, fraction: { exclusiveMin: 0, max: 1 },
  topRadius: { min: 0 }, bottomRadius: { min: 0 }, innerRadius: { min: 0 }, endRadius: { min: 0 }, topLength: { min: 0 }, fillet: { min: 0 },
};

export function numericRules(command, key) {
  if (key === "endScale" || command === "part.rib" && key === "thickness") return { exclusiveMin: 0 };
  if (key === "angle" && command.startsWith("part.drill")) return { exclusiveMin: 0, exclusiveMax: 180 };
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

export function dimensionFields(parameters, features) {
  const fields = new Map();
  for (const { id, unit } of parameters) if (unit) fields.set(id, { id, unit });
  for (const feature of features) {
    if (feature.suppressed || feature.deferred || feature.blockedBy?.length) continue;
    const bindings = Object.entries(feature.inputs);
    for (const { field, value } of feature.overrides ?? []) bindings.push([field, value]);
    for (const [key, input] of bindings) {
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

const holeFields = {
  radius: ["孔半径", "Hole radius", "孔径", "Hole diameter"],
  depth: ["孔深", "Hole depth"], boreDepth: ["沉孔深度", "Counterbore depth"],
  boreRadius: ["沉孔半径", "Counterbore radius", "沉孔直径", "Counterbore diameter"],
  sinkRadius: ["锥口半径", "Countersink radius", "锥口直径", "Countersink diameter"],
};
const dimensions = {
  "part.hole": holeFields, "part.counterbore": holeFields, "part.countersink": holeFields,
  "part.polar": { radius: ["分布圆半径", "Pitch radius", "分布圆直径", "Pitch diameter"], count: ["阵列数量", "Instance count"] },
  "part.fillet": { radius: ["圆角半径", "Fillet radius"] },
  "part.shell": { thickness: ["壁厚", "Wall thickness"] },
  "part.shellWalls": { thickness: ["基本壁厚", "Base thickness"], wallThickness: ["指定壁厚", "Selected wall thickness"] },
  "part.rib": { thickness: ["筋厚", "Rib thickness"], height: ["筋高", "Rib height"] },
  "curve.filletPolyline": { radius: ["过渡半径", "Bend radius"] },
  "surface.thicken": { thickness: ["加厚距离", "Thickness"] },
  "surface.thickenBoth": { thickness: ["总厚度", "Total thickness"] },
  "sketch.roundedRectangle": { width: ["轮廓宽度", "Profile width"], height: ["轮廓高度", "Profile height"], radius: ["圆角半径", "Corner radius"] },
  "part.chamfer": { distance: ["倒角距离", "Chamfer distance"] },
  "part.box": { length: ["长度", "Length"], width: ["宽度", "Width"], height: ["高度", "Height"] },
  "part.cylinder": { radius: ["圆柱半径", "Cylinder radius", "圆柱直径", "Cylinder diameter"], height: ["圆柱高度", "Cylinder height"] },
};

export function dimensionLabel(command, field) {
  return dimensions[command]?.[field];
}

export function dimensionNames(model, features) {
  const parameters = new Map(model.parameters.map(p => [p.id, p]));
  const names = new Map();
  function assign(id, zh, en, unit) {
    if (names.has(id) && names.get(id)?.label.zh !== zh) names.set(id, null);
    else names.set(id, { label: { zh, en }, unit });
  }
  for (const feature of features) {
    if (feature.suppressed || feature.deferred || feature.blockedBy?.length) continue;
    for (const [key, labels] of Object.entries(dimensions[feature.command] ?? {})) {
      const p = parameters.get(feature.inputs[key]?.parameter);
      if (!p) continue;
      if (Number.isFinite(p.definition)) assign(p.id, labels[0], labels[1], key === "count" ? undefined : "mm");
      else if (labels[2] && p.dependencies.length === 1 &&
        p.definition.expression.replaceAll(/\s/g, "") === p.dependencies[0] + "/2")
        assign(p.dependencies[0], labels[2], labels[3], "mm");
    }
  }
  const counts = new Map();
  for (const item of names.values()) if (item) counts.set(item.label.zh, (counts.get(item.label.zh) ?? 0) + 1);
  for (const [id, item] of names) if (!item || counts.get(item.label.zh) > 1) names.delete(id);
  return names;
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
