import { adjustmentFields } from "../shared/parameter-panel.js";
import { geometryReference, geometryLabel, defaultIdFormats } from "../shared/geometry-ids.js";

export function geometryTarget(design, pick) {
  const output = pick.ref === (design.featureModel?.output ?? "base");
  const part = output ? design.parts?.[pick.item ?? 0] : null;
  const start = part?.[pick.kind === "faces" ? "faceStart" : "edgeStart"] ?? 0;
  const index = start + pick.index;
  return { ...pick, index, entityName: part?.name,
    label: geometryLabel(pick.kind, index, design.geometryIds ?? defaultIdFormats),
    reference: output ? geometryReference(design.geometryScope, design.revision, pick.kind, index) : null };
}

export function defaultVisibility(view) {
  return { isolate: null, visibility: Object.fromEntries(view.objects.filter(o => !o.selection).map(o => [o.id, o.visible])) };
}

export function sourceFeature(item, features) {
  return features.get(item.definition ?? item.sourceRef ?? item.ref);
}

export function canvasModel(project, language) {
  const model = project.design.featureModel ?? { output: "base", features: [] };
  const view = project.context;
  const features = new Map(model.features.map(f => [f.id, f]));
  const objects = view.objects.filter(o => !o.selection && (o.ref === model.output || view.shown.includes(o.id))).map(o => {
    const source = sourceFeature(o, features);
    const visible = view.shown.includes(o.id);
    return { ...o, source, visible, inputs: new Set(o.parameterIds) };
  });
  const selected = objects.find(o => o.id === (view.focused ?? view.selection[0]?.object));
  const outputs = objects.filter(o => o.ref === model.output);
  const fields = adjustmentFields(project).map(field => {
    const usedBy = object => field.parameterIds.some(id => object.inputs?.has(id));
    const owners = outputs.filter(usedBy);
    const owner = selected && usedBy(selected) ? selected : owners.find(o => o.visible) ?? objects.find(o => o.visible && usedBy(o));
    const partGroup = owners.length === 1 ? owners[0].name : owners.length > 1 ? (language === "zh" ? "共用尺寸" : "Shared dimensions") : null;
    const integer = field.type === "integer";
    const step = integer ? Math.max(1, Math.round(field.step ?? 1)) : field.step ?? (Math.abs(field.value) < 2 ? 0.1 : 1);
    return { ...field, step, partGroup, object: owner?.id, title: field.label[language] ?? field.label.en };
  });
  const related = new Set(fields.filter(f => selected && f.object === selected.id).map(f => f.id));
  const picks = view.selection.map(pick => geometryTarget(project.design, pick));
  const targets = picks.filter(pick => pick.reference);
  const pair = view.selection.length === 2 && targets.length === 2 && targets[0].object !== targets[1].object &&
    targets.map(t => objects.find(o => o.id === t.object)?.partId);
  return { model, fields, objects, selected, related, picks, targets, pair: pair && pair.every(Boolean) ? pair : null };
}

function geometryName(tr, geometry, part) {
  if (geometry?.hole) return tr("孔壁","Bore");
  if (geometry?.type === "plane") return tr("平面","Plane");
  if (geometry?.type === "cylinder") return tr("圆柱面","Cylinder");
  if (geometry?.type === "circle") return tr("圆边","Circular edge");
  return part.kind === "faces" ? tr("面","Face") : tr("边","Edge");
}

export function selectionParts(c, part) {
  if (!part) return [c.selected.name];
  const geometry = c.view.selection.length === 1 ? c.geometry : null;
  const diameter = geometry?.radius != null && ["cylinder", "circle", "sphere"].includes(geometry.type)
    ? "Ø" + +(geometry.radius * 2).toFixed(4) + " mm" : null;
  const name = c.objects.find(o => o.id === part.object)?.name;
  const detail = [geometryName(c.tr, geometry, part), diameter].filter(Boolean).join(" · ");
  return [name, detail, part.label].filter(Boolean);
}

export function selectionReferences(canvas) {
  if (!canvas?.selected || canvas.hasChanges || canvas.preview || canvas.locked) return null;
  const { project, selected, targets, view } = canvas;
  if (targets.length !== view.selection.length) return null;
  const base = { projectId: project.id, modelFile: project.modelFile, expectedRevision: project.head, note: "" };
  if (!targets.length) return [{ ...base, kind: "object", objectId: selected.id, label: selected.name }];
  return targets.map(part => ({
    ...base, kind: part.kind, reference: part.reference,
    label: selectionParts(canvas, part).join(" · "),
  }));
}
