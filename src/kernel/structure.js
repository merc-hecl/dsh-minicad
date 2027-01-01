import * as cad from "@classcad/smlibwasm";
import { localizedError } from "../shared/errors.js";
import { values } from "../shared/parameters.js";

const axes = [cad.Axis.X, cad.Axis.Y, cad.Axis.Z];

function place(shape, member) {
  for (const [i, angle] of (member.rotation ?? []).entries()) {
    if (angle) shape = shape.rotate(axes[i], angle);
  }
  return shape.translate(...(member.translation ?? [0, 0, 0]));
}

export function unplace(item, placements) {
  for (const member of placements) {
    if (member.translation) item = item.translate(...member.translation.map(n => -n));
    for (let i = 2; i >= 0; i--) {
      if (member.rotation?.[i]) item = item.rotate(axes[i], -member.rotation[i]);
    }
  }
  return item;
}

export function compose({ members }, { objects }) {
  const ids = new Set(), parts = [];
  for (const [index, member] of members.entries()) {
    const invalid = (zh, en) => {
      throw Object.assign(localizedError(zh, en, ": " + member.id), { code: "INVALID_ASSEMBLY_MEMBER",
        details: { field: "members", path: "members." + index, member: member.id } });
    };
    if (member.id.trim() !== member.id || !member.id || ids.has(member.id))
      invalid("实例标识无效或重复", "Invalid or duplicate instance ID");
    ids.add(member.id);
    const source = objects.feature(member.ref);
    const shape = objects.get(member.ref);
    if (!source || !(shape instanceof cad.Part) && source.command !== "assembly.compose")
      invalid("请选择单个零件或子装配", "Select one part or a subassembly");
    for (const part of [shape].flat()) {
      if (parts.length >= 100) invalid("装配展开后超过 100 件", "Assembly exceeds 100 parts after expansion");
      parts.push(place(part, member));
    }
  }
  return parts;
}

export function occurrences(feature, features) {
  return feature.inputs.members.flatMap(member => {
    const source = features.get(member.ref);
    return source.outputs.map(output => {
      const path = [member.id, ...output.path ?? []];
      const origin = output.origin ?? output.uid;
      return { key: JSON.stringify([path, origin]), source: output.uid, path, origin,
        definition: output.definition ?? source.id, label: output.path ? output.label : member.name };
    });
  });
}

function definitionInfo(feature, model, objects, features) {
  const group = feature.command === "assembly.compose";
  const source = objects.get(feature.outputs[0].uid);
  const fields = group ? model.properties[feature.uid] : source.properties;
  const external = group ? [] : source.featureIds.flatMap(id => {
    const item = features.get(id)?.external;
    return item ? [{ id, file: item.file, format: item.format, sha256: item.sha256 }] : [];
  });
  return { id: feature.id, uid: feature.uid, kind: group ? "assembly" : "part",
    code: fields?.code ?? feature.id, name: fields?.name ?? feature.name, material: fields?.material,
    ...(external.length && { external }), quantity: 0, references: 0 };
}

export function assemblyStructure(model) {
  const features = new Map(model.features.map(f => [f.id, f]));
  const root = features.get(model.output);
  if (root?.command !== "assembly.compose") return;
  const objects = new Map(model.objects.map(o => [o.id, o]));
  const definitions = new Map(), codes = new Map(), instances = [];
  const members = new Map(root.outputs.map(item => [JSON.stringify(item.path), objects.get(item.uid)]));
  function visit(feature, path, placements, parent, slot, inherited) {
    const info = definitions.get(feature.id) ?? definitionInfo(feature, model, objects, features);
    const prior = codes.get(info.code);
    if (prior && prior !== feature.id)
      throw Object.assign(localizedError("多个定义使用同一件号", "Part number belongs to multiple definitions", ": " + info.code),
        { code: "DUPLICATE_PART_NUMBER", details: { code: info.code, definitions: [prior, feature.id] } });
    codes.set(info.code, feature.id);
    definitions.set(feature.id, info);
    const leaf = members.get(JSON.stringify(path));
    const reference = leaf ? !!leaf.properties.reference : inherited || !!model.properties[feature.uid]?.reference;
    if (leaf && (leaf.properties.code !== info.code || leaf.properties.material !== info.material))
      throw localizedError("请在零件定义上设置件号与材料", "Set the part number and material on the definition", ": " + feature.id);
    if (reference) info.references++;
    else info.quantity++;
    if (slot) instances.push({ path, owner: parent, member: slot.id, ref: feature.id, name: leaf?.name ?? slot.name ?? info.name,
      code: info.code, ...(info.material && { material: info.material }), reference, placements, ...(leaf && { partId: leaf.partId }) });
    if (info.kind === "part") return;
    for (const member of values(feature.inputs.members, model.values)) {
      const pose = { translation: member.translation ?? [0, 0, 0], rotation: member.rotation ?? [0, 0, 0] };
      visit(features.get(member.ref), [...path, member.id], [...placements, pose], feature.id, member, reference);
    }
  }
  visit(root, [], [], null, null, false);
  const list = [...definitions.values()];
  return { root: root.id, definitions: list, instances, bom: list.filter(d => d.kind === "part" && d.quantity > 0)
    .map(({ id, code, name, material, quantity }) => ({ id, code, name, material, quantity })) };
}
