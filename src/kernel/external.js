import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { localizedError } from "../shared/errors.js";
import { fileBytes, inside } from "./files.js";
import { solidcraft } from "./solidcraft.js";

const digest = data => createHash("sha256").update(data).digest("hex");
const asset = hash => "features/assets/" + hash;
const extensions = new Map([["files.solidcraft", [".sc"]], ["files.stepImport", [".step", ".stp"]]]);

function invalid() {
  throw Object.assign(localizedError("请选择外部特征的同格式文件，或修改 SolidCraft 用户参数",
    "Select a file of the same format for an external feature or edit SolidCraft user parameters"),
  { code: "INVALID_EXTERNAL_UPDATE" });
}

function verified(bytes, hash) {
  if (!bytes || digest(bytes) !== hash)
    throw Object.assign(localizedError("外部 CAD 文件已更改，请重新读取", "External CAD file changed. Reload the source."),
      { code: "EXTERNAL_FILE_CHANGED" });
  return bytes;
}

export function externalBytes(folder, hash) {
  return verified(fileBytes(inside(folder, asset(hash))), hash);
}

function writablePath(directory, file) {
  const path = inside(directory, file);
  const target = relative(directory, path);
  if (!["resources", "references"].includes(target.split(sep)[0]) || extname(path).toLowerCase() !== ".sc") invalid();
  if (existsSync(path) && relative(realpathSync(directory), realpathSync(path)) !== target) invalid();
  return path;
}

export function stageWriteBack(directory, changes, materials, inputs, model) {
  const operation = JSON.parse(materials.get("operations.json"));
  if (operation.tool !== "cad_execute") return;
  for (const edit of operation.operations) {
    if (edit.op !== "update_external" || !edit.writeBack) continue;
    const external = model.features.find(f => f.id === edit.id)?.external;
    if (!external?.nativeAsset || !edit.parameters?.length) invalid();
    const path = writablePath(directory, external.file);
    if (changes.has(path) || !inputs?.get(path)) invalid();
    changes.set(path, verified(materials.get(external.nativeAsset), external.sha256));
  }
}

export function externalSummary(feature) {
  const { file, format, sha256, stepSha256 } = feature.external;
  return { id: feature.id, name: feature.name, file, format, sha256, stepSha256 };
}

export function externalOrigins(model, selected) {
  if (!model?.features.some(f => f.external)) return [];
  const lineage = new Set(model.objects.filter(selected).flatMap(o => o.featureIds));
  return model.features.filter(f => f.external && lineage.has(f.id)).map(externalSummary);
}

export function stepProvenance(text, sources) {
  if (!sources.length) return text;
  const descriptions = new Set(sources.map(({ format, sha256 }) => {
    if (!["step", "sc"].includes(format) || !/^[a-f0-9]{64}$/.test(sha256)) invalid();
    return "'MiniCAD source " + format.toUpperCase() + " SHA256 " + sha256 + "'";
  }));
  return text.replace(/FILE_DESCRIPTION\s*\(\s*\(/i, header => header + [...descriptions].join(",") + ",");
}

export function externalBodies(shape, stepSha256) {
  const bodies = [shape].flat().map(item => ({ name: item.name || null, type: item.constructor.name }));
  const names = Map.groupBy(bodies, body => body.name);
  return bodies.map((body, i) => ({ ...body, key: body.name && names.get(body.name).length === 1 ?
    JSON.stringify([body.type, body.name]) : JSON.stringify([body.type, stepSha256, i]) }));
}

function editNative(feature, edit, folder, options) {
  const { external } = feature;
  const names = new Set(external?.document?.parameters.map(p => p.name));
  if (!edit.parameters.length || edit.parameters.some(p => !names.delete(p.name))) invalid();
  if (edit.writeBack) {
    const path = writablePath(options.directory, external.file);
    options.resourceRead(external.file, verified(fileBytes(path), external.projectSha256));
  }
  return externalBytes(folder, external.sha256);
}

export function importAsset(feature, options, edit) {
  const { base, directory, materials, resourceRead } = options;
  const folder = base?.run ? join(base.folder, "..") : base?.folder;
  const { command, external } = feature;
  const allowed = extensions.get(command);
  if (edit && (!allowed || !feature.asset || !!edit.file === !!edit.parameters ||
      edit.writeBack && !edit.parameters || edit.expectedSha256 && !edit.file)) invalid();
  if (edit?.file) feature.inputs = { ...feature.inputs, file: edit.file };
  const file = feature.inputs.file;
  const formats = allowed ?? [".smp", ".smb", ".step", ".stp", ".usd", ".usda", ".dxf", ".stl"];
  if (typeof file !== "string" || !formats.includes(extname(file).toLowerCase())) {
    if (allowed) invalid();
    throw localizedError("不支持的文件格式", "Unsupported file format");
  }
  if (feature.asset && !edit) {
    const step = external ? externalBytes(folder, external.stepSha256) : readFileSync(inside(folder, feature.asset));
    materials?.set(feature.asset, step);
    if (external?.nativeAsset && materials) materials.set(external.nativeAsset, externalBytes(folder, external.sha256));
    return step;
  }
  const data = edit?.parameters ? editNative(feature, edit, folder, options) : readFileSync(inside(directory, file));
  if (edit?.expectedSha256) verified(data, edit.expectedSha256);
  if (!edit?.parameters) resourceRead(file, data);
  const result = command === "files.solidcraft" ? solidcraft(data, edit?.parameters ?? []) : null;
  const sha256 = digest(result?.native ?? data);
  const step = result ? Buffer.from(stepProvenance(result.step.toString("utf8"), [{ format: "sc", sha256 }])) : data;
  const stepSha256 = result ? digest(step) : sha256;
  feature.asset = asset(stepSha256);
  materials?.set(feature.asset, step);
  if (!allowed) return step;
  const projectSha256 = edit?.parameters && !edit.writeBack ? external.projectSha256 : sha256;
  feature.external = { file, format: result ? "sc" : "step", unit: "mm", sha256, stepSha256, bytes: (result?.native ?? step).length,
    ...(external && { previous: { file: external.file, sha256: external.sha256,
      revision: base.state.revision, modelFile: base.state.modelFile } }),
    ...(result && { nativeAsset: asset(sha256), projectSha256, document: result.document }) };
  if (result) materials?.set(feature.external.nativeAsset, result.native);
  return step;
}
