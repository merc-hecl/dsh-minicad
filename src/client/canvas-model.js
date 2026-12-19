import { adjustmentFields } from "../shared/parameter-panel.js";
import { geometryReference, geometryLabel, defaultIdFormats } from "../shared/geometry-ids.js";

export function outputTargets(design, context) {
  const output = design.featureModel?.output ?? "base";
  return context.selection.flatMap(pick => {
    if (pick.ref !== output) return [];
    const part = design.parts?.[pick.item ?? 0];
    const start = part?.[pick.kind === "faces" ? "faceStart" : "edgeStart"] ?? 0;
    const index = start + pick.index;
    return [{ ...pick, index, entityName: part?.name,
      label: geometryLabel(pick.kind,index,design.geometryIds ?? defaultIdFormats), reference: geometryReference(design.geometryScope, design.revision, pick.kind, index) }];
  });
}

export function defaultVisibility(view) {
  return { isolate: null, visibility: Object.fromEntries(view.objects.filter(o => !o.selection).map(o => [o.id, o.visible])) };
}

export function sourceFeature(item, features) {
  return features.get(item.sourceRef ?? item.ref);
}

export function canvasModel(project, language) {
  const model = project.design.featureModel ?? { output: "base", features: [] };
  const view = project.context;
  const features = new Map(model.features.map(f => [f.id, f]));
  const objects = view.objects.filter(o => !o.selection && (o.ref === model.output || view.shown.includes(o.id))).map(o => {
    const source = sourceFeature(o, features);
    const visible = view.shown.includes(o.id);
    return { ...o, source, visible, inputs: visible && new Set(o.parameterIds) };
  });
  const selected = objects.find(o => o.id === (view.focused ?? view.selection[0]?.object));
  const fields = adjustmentFields(project).map(field => {
    const usedBy = object => field.parameterIds.some(id => object.inputs?.has(id));
    const owner = selected && usedBy(selected) ? selected : objects.find(usedBy);
    const integer = field.type === "integer";
    const step = integer ? Math.max(1, Math.round(field.step ?? 1)) : field.step ?? (Math.abs(field.value) < 2 ? 0.1 : 1);
    return { ...field, step, object: owner?.id, title: field.label[language] ?? field.label.en };
  });
  const related = new Set(fields.filter(f => selected && f.object === selected.id).map(f => f.id));
  const targets = outputTargets(project.design, view);
  const pair = view.selection.length === 2 && targets.length === 2 && targets[0].object !== targets[1].object &&
    targets.map(t => objects.find(o => o.id === t.object)?.partId);
  return { model, fields, objects, selected, related, targets, pair: pair && pair.every(Boolean) ? pair : null };
}
