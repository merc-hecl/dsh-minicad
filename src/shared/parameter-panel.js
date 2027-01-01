import { object, text, operationsSchema, checksSchema, validate } from "./cad-schema.js";
import { localizedError } from "./errors.js";
import { relationshipKinds, relationshipUpdatesSchema } from "./relationships.js";
import { featurePanelSchema } from "./features.js";
import { dimensionLabel, intersectLimits, numericRules, validDimension } from "./dimensions.js";

const label = object({ zh: text, en: text });
const recipes = ["operations", "relationshipOperations", "featureOperations", "source"];
const keyLabel = { key: text, label, group: label };
const numeric = type => object({ ...keyLabel, type: { const: type }, value: { type },
  min: { type: "number" }, max: { type: "number" }, step: { type: "number", exclusiveMinimum: 0 }, unit: text }, ["key", "label", "type", "value"]);
const choice = { anyOf: [{ type: "string" }, { type: "number" }] };
export const parameterPanelSchema = object({
  title: label,
  fields: { type: "array", minItems: 0, items: { anyOf: [
    numeric("number"), numeric("integer"),
    object({ ...keyLabel, type: { const: "toggle" }, value: { type: "boolean" } }, ["key", "label", "type", "value"]),
    object({ ...keyLabel, type: { const: "choice" }, value: choice,
      options: { type: "array", minItems: 2, maxItems: 8, items: object({ value: choice, label }) } }, ["key", "label", "type", "value", "options"]),
  ] } },
  operations: operationsSchema,
  featureOperations: featurePanelSchema,
  relationshipOperations: { ...relationshipUpdatesSchema,
    description: "Ordered updates of existing relationships on the pinned baseline. Bind adjustable values with {parameter:'key'}, e.g. [{op:'update',id:'joint-id',values:{angle:{parameter:'angle'}}}]." },
  source: { ...text, description: "Self-contained build(parameters,cad) function; cad.current is the pinned baseline." },
  part: { ...text, description: "For source only: stable assembly part ID. For operations, put part on each operation." },
  checks: checksSchema,
}, ["title", "fields"]);

export function supportedPanelRecipes(state) {
  if (!state) return [];
  if (state.featureModel) return ["featureOperations"];
  const adjustable = state.relationships?.some(item => !item.issue && relationshipKinds[item.kind]?.values);
  return adjustable ? ["operations", "relationshipOperations", "source"] : ["operations", "source"];
}

export const panelRecipeKind = panel => recipes.find(key => panel[key] !== undefined);

export function panelValues(panel, values) {
  validate(values, object(Object.fromEntries(panel.fields.map(field => [field.key,
    field.type === "choice" ? { enum: field.options.map(option => option.value) }
      : field.type === "toggle" ? { type: "boolean" }
        : { type: field.type },
  ]))), "values");
  return { ...values };
}

export function definePanel(panel) {
  validate(panel, parameterPanelSchema, "panel");
  if (!panel.fields.length) return null;
  if (new Set(panel.fields.map(field => field.key)).size !== panel.fields.length)
    throw localizedError("调整项名称重复", "Duplicate adjustment keys");
  if (recipes.filter(key => panel[key] !== undefined).length !== 1)
    throw localizedError("参数面板需要一种执行方式", "A parameter panel needs exactly one execution recipe");
  for (const field of panel.fields) {
    if (field.type === "choice" && new Set(field.options.map(option => option.value)).size !== field.options.length)
      throw localizedError("调整选项重复", "Duplicate adjustment options");
  }
  return { ...panel, values: panelValues(panel, Object.fromEntries(panel.fields.map(field => [field.key, field.value]))) };
}

export function panelView(panel, revision, dimensions) {
  const fields = panel.fields.map(field => ({ ...field, value: panel.values[field.key] }));
  for (const operation of panel.featureOperations ?? []) {
    const limits = dimensions.find(item => item.id === operation.id);
    const field = fields.find(item => item.key === operation.value.parameter);
    if (!field) continue;
    (field.parameterIds ??= []).push(operation.id);
    if (!limits || !["number", "integer"].includes(field.type)) continue;
    if (limits.unit) field.unit = limits.unit;
    intersectLimits(field.commandBounds ??= {}, limits);
    if (field.commandBounds.integer) field.type = "integer";
  }
  return { id: panel.id, revision, title: panel.title, fields };
}

function localized(value, fallback) {
  if (typeof value === "string") return { zh: value, en: value };
  return { zh: typeof value?.zh === "string" ? value.zh : fallback, en: typeof value?.en === "string" ? value.en : fallback };
}

export function adjustmentFields(project) {
  const model = project.design?.featureModel;
  const fields = (project.parameterPanel?.fields ?? []).map(({ min, max, commandBounds, ...field }) => ({
    ...field, ...commandBounds, slider: { min, max }, id: "panel:" + field.key, parameterIds: field.parameterIds ?? [], published: true,
  }));
  if (!model) return fields;
  const bound = new Set(fields.flatMap(field => field.parameterIds));
  const limits = new Map(project.dimensionFields.map(field => [field.id, field]));
  for (const p of model.parameters) {
    const meta = model.properties?.[p.uid];
    if (bound.has(p.id) || !Number.isFinite(p.definition) || meta?.editable === false || meta?.derived === true) continue;
    const rules = limits.get(p.id);
    fields.push({ ...rules, id: "native:" + p.id, key: p.id, parameterIds: [p.id], value: p.value,
      type: rules?.integer ? "integer" : "number", unit: p.unit, label: localized(meta?.label, p.id),
      ...(meta?.group ? { group: localized(meta.group, "") } : {}), published: false });
  }
  return fields;
}

const dimensionLabels = {
  diameter: ["直径", "Diameter"], radius: ["半径", "Radius"], depth: ["孔深", "Depth"],
  boreDiameter: ["沉孔直径", "Counterbore diameter"], boreDepth: ["沉孔深度", "Counterbore depth"],
  sinkDiameter: ["锥口直径", "Countersink diameter"], angle: ["角度", "Angle"],
  x: ["X 坐标", "X position"], y: ["Y 坐标", "Y position"], dx: ["水平距离", "Horizontal distance"],
  dy: ["竖直距离", "Vertical distance"], distance: ["距离", "Distance"], length: ["长度", "Length"],
  width: ["宽度", "Width"], height: ["高度", "Height"], thickness: ["厚度", "Thickness"],
  wallThickness: ["壁厚", "Wall thickness"], sides: ["边数", "Sides"], bottomRadius: ["底面半径", "Bottom radius"],
  topRadius: ["顶面半径", "Top radius"], majorRadius: ["主半径", "Major radius"], minorRadius: ["截面半径", "Minor radius"],
  twist: ["扭转角", "Twist"], endScale: ["末端比例", "End scale"], start: ["起始半径", "Start radius"],
  end: ["末端半径", "End radius"], length2: ["第二距离", "Second distance"], setback: ["退让距离", "Setback"],
  rx: ["X 半径", "X radius"], ry: ["Y 半径", "Y radius"], taper: ["拔模角", "Taper"],
  startAngle: ["起始角", "Start angle"], endAngle: ["终止角", "End angle"], pitch: ["螺距", "Pitch"],
  endRadius: ["末端半径", "End radius"], sagitta: ["矢高", "Sagitta"], fillet: ["圆角半径", "Corner radius"],
  size: ["字高", "Text size"], tolerance: ["公差", "Tolerance"], topLength: ["顶面长度", "Top length"],
  innerRadius: ["内半径", "Inner radius"], outerRadius: ["外半径", "Outer radius"], kFactor: ["K 因子", "K factor"],
};

export function featureFields(trace, scope) {
  const single = scope === "instance";
  const tool = trace.features.some(f => ["part.hole", "part.counterbore", "part.countersink"].includes(f.command));
  return trace.dimensions.filter(d => d.instance || !single && !trace.sketch?.group).map(d => {
    const owner = trace.features.find(f => f.id === d.id);
    const target = single ? d : d.group ?? d;
    const instance = single ? d.instance : undefined;
    const operation = { op: "set_dimension", id: d.id, field: d.field, ...(instance && { instance }) };
    const diameter = tool && ["radius", "sinkRadius", "boreRadius"].includes(d.kind);
    const scale = diameter ? 2 : 1;
    const key = diameter ? d.kind === "radius" ? "diameter" : d.kind.replace("Radius", "Diameter") : d.kind;
    const [zh, en] = trace.placement && ["x", "y"].includes(key)
      ? [key.toUpperCase() + " 偏移", key.toUpperCase() + " offset"]
      : dimensionLabel(owner.command, key) ?? dimensionLabels[key] ?? [key, key];
    const suffix = trace.dimensions.some(item => item !== d && item.id === d.id && item.kind === d.kind) ? " · " + d.field : "";
    const label = { zh: zh + suffix, en: en + suffix };
    const duplicate = trace.features.some(f => f.id !== owner.id && f.name === owner.name);
    const member = trace.instance ? "#" + (trace.instance.index + 1) : instance;
    return { ...numericRules(owner.command, d.kind), id: JSON.stringify([d.id, d.field, instance]), key: d.field,
      type: d.type === "int" ? "integer" : "number", value: target.value * scale, operation, scale,
      inherited: (single ? d.group.value : d.base) * scale, overridden: target.overridden, binding: target.binding,
      member: single ? member : undefined, groupSize: !single ? d.group : undefined,
      label, unit: d.unit, parameterIds: [], partGroup: duplicate ? owner.name + " · " + owner.id : owner.name };
  });
}

export function adjustmentRequest(project, fields, draft, language, commit, interactive) {
  const target = { projectId: project.id, modelFile: project.modelFile, expectedRevision: project.head };
  const values = Object.fromEntries(fields.filter(f => f.published).map(f => [f.key, draft[f.id]]));
  const changes = fields.filter(f => !f.published && draft[f.id] !== f.value);
  if (fields[0]?.operation) {
    const operations = changes.map(f => {
      const value = draft[f.id];
      return { ...f.operation, value: value === null || value?.parameter ? value : value / f.scale };
    });
    const multiple = new Set(changes.map(f => f.partGroup)).size > 1;
    const summary = panelChangeSummary(changes.map(f => {
      const value = draft[f.id];
      const binding = value?.parameter;
      const text = binding ? "=" + binding : undefined;
      const label = multiple ? { zh: f.partGroup + " · " + f.label.zh, en: f.partGroup + " · " + f.label.en } : f.label;
      return { ...f, label, from: f.value, to: value ?? f.inherited, ...(binding && { toLabel: { zh: text, en: text } }) };
    }), language);
    const { partGroup, member, groupSize } = changes[0] ?? fields[0];
    const scope = groupSize ? language === "zh" ? "整组" : "Group" : member;
    return { method: "execute", args: { ...target, operations, summary: [!multiple && partGroup, scope, summary].filter(Boolean).join(" · "), commit, scene: !commit } };
  }
  if (project.parameterPanel) {
    const nativeValues = Object.fromEntries(changes.map(f => [f.key, draft[f.id]]));
    return { method: commit ? "apply_panel" : "preview_panel",
      args: { ...target, panelId: project.parameterPanel.id, values, language, ...(changes.length ? { nativeValues } : {}),
        ...(!commit ? { interactive, scene: !!project.design.featureModel } : {}) } };
  }
  const operations = changes.map(f => ({ op: "set_parameter", id: f.key, value: draft[f.id] }));
  const summary = panelChangeSummary(changes.map(f => ({ ...f, from: f.value, to: draft[f.id] })), language);
  return { method: "execute", args: { ...target, operations, summary, commit, scene: !commit } };
}

export function nativePanelChanges(project, values) {
  if (values === undefined) return [];
  const fields = new Map(adjustmentFields(project).filter(f => !f.published).map(f => [f.key, f]));
  return Object.entries(values).map(([key, to]) => {
    const field = fields.get(key);
    if (!field || !validDimension(field, to))
      throw localizedError("参数不可调整或超出范围", "Parameter unavailable or outside its limits", ": " + key);
    return { key, label: field.label, unit: field.unit, from: field.value, to };
  }).filter(change => change.from !== change.to);
}

export function panelChanges(panel, before, after) {
  return panel.fields.filter(field => before[field.key] !== after[field.key]).map(field => ({
    key: field.key, label: field.label, from: before[field.key], to: after[field.key],
    ...(field.unit ? { unit: field.unit } : {}),
    ...(field.options?.find(option => option.value === before[field.key]) ? { fromLabel: field.options.find(option => option.value === before[field.key]).label } : {}),
    ...(field.options?.find(option => option.value === after[field.key]) ? { toLabel: field.options.find(option => option.value === after[field.key]).label } : {}),
  }));
}

export function panelChangeSummary(changes, language) {
  const lang = language === "zh" ? "zh" : "en";
  const value = (raw, label, unit) => label ? label[lang]
    : typeof raw === "boolean" ? (lang === "zh" ? raw ? "开" : "关" : raw ? "On" : "Off")
      : `${raw}${unit ? ` ${unit}` : ""}`;
  return changes.map(change => `${change.label[lang]}: ${value(change.from, change.fromLabel, change.unit)} → ${value(change.to, change.toLabel, change.unit)}`)
    .join(lang === "zh" ? "；" : "; ");
}
