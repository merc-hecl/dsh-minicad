import { geometryReference, geometryLabel, defaultIdFormats } from "../shared/geometry-ids.js";

export function outputTargets(design, context) {
  const output = design.featureModel.output;
  return context.selection.flatMap(pick => {
    if (pick.ref !== output) return [];
    const part = design.parts?.[pick.item ?? 0];
    const start = part?.[pick.kind === "faces" ? "faceStart" : "edgeStart"] ?? 0;
    const index = start + pick.index;
    return [{ ...pick, index, entityName: part?.name,
      label: geometryLabel(pick.kind,index,design.geometryIds ?? defaultIdFormats), reference: geometryReference(design.geometryScope, design.revision, pick.kind, index) }];
  });
}

export function sourceFeature(item, features) {
  return features.get(item.sourceRef ?? item.ref);
}

export function canvasModel(project, language) {
  const model = project.design.featureModel;
  const view = project.context;
  const features = new Map(model.features.map(f => [f.id, f]));
  const metadata = new Map(project.dimensionFields?.map(item => [item.id, item]));
  const objects = view.objects.filter(o => !o.selection && (o.visible || view.shown.includes(o.id))).map(o => {
    const source = sourceFeature(o, features);
    const visible = view.shown.includes(o.id);
    return { ...o, source, visible, inputs: visible && new Set(o.parameterIds) };
  });
  const selected = objects.find(o => o.id === (view.focused ?? view.selection[0]?.object));
  const related = selected?.inputs ?? new Set();
  const fields = model.parameters.filter(p => Number.isFinite(p.definition)).map(p => {
    const info = metadata.get(p.id);
    const owner = related.has(p.id) ? selected : objects.find(o => o.inputs && o.inputs.has(p.id));
    const score = (related.has(p.id) ? 4 : 0) + (info?.label ? 2 : 0) + (owner ? 1 : 0);
    const step = info?.integer ? Math.max(1, Math.round(info.step ?? 1)) : info?.step ?? (Math.abs(p.value) < 2 ? 0.1 : 1);
    return { ...p, ...info, published: !!info?.label, object: owner?.id, label: info?.label?.[language] ?? p.id, unit: info?.unit ?? "",
      step, score };
  }).sort((a,b) => b.score - a.score);
  return { fields, objects, selected, related, targets: outputTargets(project.design, view) };
}
