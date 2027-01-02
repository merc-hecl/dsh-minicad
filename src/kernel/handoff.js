import fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { validate } from "../shared/cad-schema.js";
import { deliveryParts, handoffSchema } from "../shared/delivery.js";
import { localizedError } from "../shared/errors.js";
import { inside, jsonBytes } from "./files.js";
import { externalOrigins } from "./external.js";
import { inspectDesign } from "./inspection-plan.js";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
function names(kind, record) {
  if (kind === "reports") return ["batch.json", "results.csv"];
  return ["manifest.json", "model.step", ...(record.drawings ?? []).map((_, i) => "sheet-" + (i + 1) + ".svg")];
}
const recordPath = (kind, id, name) => "records/" + kind + "/" + id + "/" + name;

export function recordFiles(root, kind, record) {
  const files = {};
  const required = names(kind, record);
  if (/^[0-9a-f-]{36}$/.test(record.id) && record.files?.length === required.length) {
    for (const name of required) {
      const path = recordPath(kind, record.id, name);
      const entry = record.files.find(file => file.path === path);
      const file = inside(root, path);
      if (!entry || !fs.existsSync(file) || !fs.lstatSync(file).isFile()) break;
      const bytes = fs.readFileSync(file);
      if (digest(bytes) !== entry.sha256) break;
      files[path] = bytes;
    }
  }
  if (Object.keys(files).length !== required.length)
    throw localizedError("工程记录缺失或已更改", "Project record missing or changed", ": " + record.id);
  return files;
}

function saveRecord(store, key, kind, args, metadata, outputs) {
  const { modelFile, expectedRevision: revision } = args;
  return store.exclusive(() => {
    const [root, data, task] = store.locate(key);
    const model = task.models[modelFile];
    if (!model?.head) throw localizedError("请先完成建模", "Build a model first");
    store.expect(model.head, args);
    if (store.project(key, modelFile).workingTreeChanged)
      throw localizedError("工作文件已更改", "Working files have changed");
    for (const report of metadata.reports ?? []) recordFiles(root, "reports", report);
    const record = { id: randomUUID(), modelFile, revision, createdAt: new Date().toISOString(), ...metadata };
    const changes = new Map();
    record.files = names(kind, record).map(name => {
      const bytes = outputs[name], path = recordPath(kind, record.id, name);
      changes.set(inside(root, path), bytes);
      return { path, sha256: digest(bytes) };
    });
    (model[kind] ??= []).push(record);
    changes.set(store.designFile(root), store.workspaceBytes(data));
    store.commit(changes);
    return record;
  });
}

function csvValue(value) {
  if (value == null) return "";
  if (typeof value === "number") return String(value);
  const s = typeof value === "string" ? value : JSON.stringify(value);
  return '"' + (/^\s*[=+@-]/.test(s) ? "'" : "") + s.replaceAll('"', '""') + '"';
}

function resultsTable(items) {
  const rows = items.map(item => {
    const { index, id, status, error, metrics } = item;
    const row = { index, id, status, error: error?.message };
    for (const [key, value] of Object.entries(item.parameters ?? {})) row["input." + key] = value;
    for (const [key, value] of Object.entries(metrics ?? {})) row["model." + key] = value;
    for (const part of item.parts ?? []) {
      const key = "part." + part.id + ".";
      row[key + "name"] = part.name;
      row[key + "volume"] = part.volume;
      part.center.forEach((v, i) => row[key + "xyz"[i]] = v);
    }
    for (const check of item.inspection?.items ?? []) {
      const key = "check." + check.id + ".";
      row[key + "value"] = check.value;
      row[key + "unit"] = check.unit;
      row[key + "status"] = check.status;
      row[key + "deviation"] = check.deviation;
    }
    item.queries?.forEach((list, i) => {
      row["query." + i + ".count"] = list.length;
      row["query." + i + ".colors"] = list.map(e => e.effectiveColor ?? e.color);
    });
    item.measurements?.forEach((m, i) => row["measurement." + i + "." + m.unit] = m.value);
    item.validation?.results.forEach((m, i) => row["validation." + i] = m.passed);
    item.results?.forEach((result, i) => row["result." + i] = result);
    item.fit?.forEach(({ distance, interferenceVolume, relation }, i) => {
      row["pair." + i + ".distance"] = distance;
      row["pair." + i + ".overlap"] = interferenceVolume;
      row["pair." + i + ".relation"] = relation;
    });
    return row;
  });
  const keys = [...new Set(rows.flatMap(Object.keys))];
  const lines = [keys, ...rows.map(row => keys.map(k => row[k]))];
  return Buffer.from("\ufeff" + lines.map(row => row.map(csvValue).join(",")).join("\r\n") + "\r\n");
}

export function saveBatch(store, key, args, result, input) {
  const name = args.report.trim();
  if (!name) throw localizedError("请输入报告名称", "Enter a report name");
  return saveRecord(store, key, "reports", args, { name, summary: result.summary }, {
    "batch.json": jsonBytes({ ...result, input }), "results.csv": resultsTable(result.items),
  });
}

export async function handoff(store, key, args) {
  const { modelFile, expectedRevision: revision, action, approval, scope = "product" } = args;
  validate(Object.fromEntries(Object.entries(args).filter(([k]) => Object.hasOwn(handoffSchema.properties, k))), handoffSchema, "handoff");
  const project = store.project(key, modelFile);
  store.expect(project.head, args);
  const saved = store.snapshot(key, revision, modelFile);
  if (!saved) throw localizedError("请先完成建模", "Build a model first");
  const { state } = saved, api = await store.kernel(), shape = await store.shape(saved);
  try {
    const parts = deliveryParts(state);
    const excluded = scope === "all" ? [] : parts.filter(p => p.properties?.reference);
    const included = parts.filter(p => !excluded.includes(p));
    const inspection = inspectDesign(api, shape, state, [], state.featureModel, api.modelScope(key, modelFile), revision);
    const issues = [], reports = [];
    if (project.workingTreeChanged) issues.push({ code: "WORKING_FILES_CHANGED" });
    if (!included.length) issues.push({ code: "EMPTY_SELECTION" });
    if (state.geometryType === "mesh") issues.push({ code: "STEP_UNAVAILABLE" });
    const criteria = args.checks ?? inspection?.items.map(i => i.id) ?? [];
    for (const id of new Set(criteria)) {
      const item = inspection?.items.find(i => i.id === id);
      if (item?.status !== "passed") issues.push({ code: "CHECK", id, status: item?.status ?? "missing" });
    }
    for (const id of new Set(args.reports)) {
      const report = project.reports.find(r => r.id === id);
      if (!report) { issues.push({ code: "REPORT_MISSING", id }); continue; }
      try {
        recordFiles(project.directory, "reports", report);
        reports.push(report);
      } catch { issues.push({ code: "REPORT_CHANGED", id }); }
    }
    const drawings = [], sheets = {};
    for (const id of new Set(args.drawings)) {
      const sheet = state.drawings?.find(item => item.id === id);
      if (!sheet?.ready) {
        issues.push({ code: sheet ? "DRAWING_REVIEW" : "DRAWING_MISSING", id });
        continue;
      }
      if (sheet.part && !included.some(part => part.id === sheet.part)) {
        issues.push({ code: "DRAWING_EXCLUDED", id });
        continue;
      }
      const name = "sheet-" + (drawings.length + 1) + ".svg";
      sheets[name] = api.renderDrawing(shape, state, id, args.language);
      drawings.push({ id, title: sheet.title, part: sheet.part, name, sha256: digest(sheets[name]) });
    }
    const result = { modelFile, revision, scope, included, excluded, criteria, inspection, reports, drawings, issues };
    if (action === "issue" && !approval?.trim()) issues.push({ code: "APPROVAL_REQUIRED" });
    if (issues.length) return { ...result, ready: false };
    const sources = externalOrigins(state.featureModel, o => o.ref === state.featureModel.output &&
      (!o.partId || included.some(p => p.id === o.partId)));
    const { bytes, readback } = api.exportGeometry(shape, "step", undefined, new Set(excluded.map(p => p.id)), sources);
    if (!readback) throw localizedError("当前模型无法回读 STEP 实体", "No STEP solids to verify");
    const review = { ...result, ready: true, readback, sources, unit: "mm", sha256: digest(bytes) };
    if (action === "review") return review;
    const decision = { approval: approval.trim(), actor: args.fromWorkbench ? "user" : args.contextId ?? "script" };
    const manifest = { ...review, ...decision, parameters: state.featureModel?.values, summary: state.summary };
    const record = saveRecord(store, key, "handoffs", args, { ...decision, reports, drawings, scope, readback }, {
      "manifest.json": jsonBytes(manifest), "model.step": bytes, ...sheets,
    });
    return { ...review, record };
  } finally { shape.dispose(); }
}
