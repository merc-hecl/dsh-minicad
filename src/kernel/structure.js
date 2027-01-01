import * as cad from "@classcad/smlibwasm";
import { localizedError } from "../shared/errors.js";
import { solveAssembly, transformDatum } from "./mates.js";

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

export function compose({ members, mates = [] }, context) {
  const { objects } = context;
  const ids = new Set(), parts = [];
  const shapes = [];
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
      if (shapes.length >= 100) invalid("装配展开后超过 100 件", "Assembly exceeds 100 parts after expansion");
      shapes.push({ part, index });
    }
  }
  const poses = solveAssembly(members, mates, context);
  for (const { part, index } of shapes) parts.push(place(part, poses[index]));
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
  const definitions = new Map(), codes = new Map(), instances = [], mates = [], mobility = [];
  const members = new Map(root.outputs.map(item => [JSON.stringify(item.path), objects.get(item.uid)]));
  function visit(feature, path, placements, parent, slot, inherited, world) {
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
    for (const mate of feature.kinematics.mates) {
      mates.push({ ...mate, owner: feature.id, path,
        ...(mate.base && { base: transformDatum(world, mate.base) }),
        ...(mate.follower && { follower: transformDatum(world, mate.follower) }) });
    }
    for (const [i, member] of feature.inputs.members.entries()) {
      const { translation, rotation, translations, rotations, pivot, parent, dof } = feature.kinematics.poses[i];
      const axes = list => list.map(axis => [...world.rotateVector(axis)]);
      const branch = [...path, member.id];
      mobility.push({ path: branch, ...(parent && { parent: [...path, parent] }), dof,
        translations: axes(translations), rotations: axes(rotations), ...(pivot && { pivot: [...world.mul(pivot)] }) });
      visit(features.get(member.ref), branch, [...placements, { translation, rotation }], feature.id, member, reference,
        world.mul(new cad.Location(translation, rotation)));
    }
  }
  visit(root, [], [], null, null, false, new cad.Location());
  const list = [...definitions.values()];
  return { root: root.id, definitions: list, instances, mates, mobility, dof: mobility.reduce((sum, m) => sum + m.dof, 0),
    bom: list.filter(d => d.kind === "part" && d.quantity > 0)
    .map(({ id, code, name, material, quantity }) => ({ id, code, name, material, quantity })) };
}
