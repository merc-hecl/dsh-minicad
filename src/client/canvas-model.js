import { dependenciesOf } from "../shared/design.js";
import { drivers } from "../shared/proposal.js";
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
  const output = features.get(item.ref);
  if (output?.command !== "part.compound" || output.inputs.bodies.length !== output.output.length) return output;
  const ref = output.inputs.bodies[item.item];
  return features.get(typeof ref === "string" ? ref.slice(1) : ref?.ref) ?? output;
}

function inputsOf(model, source, parameters) {
  const found = new Set();
  if (!source) return found;
  const history = new Set([source.id, ...dependenciesOf(model, source.id).upstream]);
  function visit(id) {
    if (found.has(id)) return;
    found.add(id);
    parameters.get(id)?.dependencies.forEach(visit);
  }
  for (let i = model.features.length - 1; i >= 0; i--) {
    const feature = model.features[i];
    if (history.has(feature.id)) feature.dependencies.parameters.forEach(visit);
  }
  return found;
}

export function canvasModel(project, language) {
  const model = project.design.featureModel;
  const view = project.context;
  const features = new Map(model.features.map(f => [f.id, f]));
  const parameters = new Map(model.parameters.map(p => [p.id, p]));
  const metadata = new Map(project.dimensionFields?.map(item => [item.id, item]));
  const inputs = new Map();
  const objects = view.objects.filter(o => !o.selection && (o.visible || view.shown.includes(o.id))).map(o => {
    const source = sourceFeature(o, features);
    const name = source && source.id !== o.ref ? source.name : o.name;
    const visible = view.shown.includes(o.id);
    if (visible && !inputs.has(source)) inputs.set(source, inputsOf(model, source, parameters));
    return { ...o, name, source, visible, inputs: visible && inputs.get(source) };
  });
  const selected = objects.find(o => o.id === (view.focused ?? view.selection[0]?.object));
  const related = selected?.inputs ?? new Set();
  const options = view.proposal?.options ?? [];
  const proposed = new Set(options.flatMap(o => Object.keys(o.values)));
  const fields = drivers(model).map(p => {
    const info = metadata.get(p.id);
    const locked = Object.hasOwn(view.locks, p.id);
    const pending = proposed.has(p.id) || Object.hasOwn(view.proposal?.draft ?? {}, p.id);
    const owner = related.has(p.id) ? selected : objects.find(o => o.inputs && o.inputs.has(p.id));
    const score = (pending ? 16 : 0) + (related.has(p.id) ? 8 : 0) + (info?.label ? 4 : 0) + (locked ? 2 : 0) + (owner ? 1 : 0);
    const step = info?.integer ? Math.max(1, Math.round(info.step ?? 1)) : info?.step ?? (Math.abs(p.value) < 2 ? 0.1 : 1);
    return { ...p, ...info, published: !!info?.label, object: owner?.id, label: info?.label?.[language] ?? p.id, unit: info?.unit ?? "",
      step, locked, pending, score };
  }).sort((a,b) => b.score - a.score);
  return { fields, objects, selected, related, targets: outputTargets(project.design, view) };
}
