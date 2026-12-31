import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorker } from "../src/host/worker.js";
import { createCadTools } from "../src/host/tools.js";
import { withWorkspace } from "dsh-minicad/workspace";

const modelFile = "model.smp";
const target = { modelFile, expectedRevision: 1 };
const label = { zh: "板宽", en: "Width" };
const panel = {
  title: label,
  fields: [{ key: "w", type: "number", value: 12, label, min: 5, max: 50 }],
  featureOperations: [{ op: "set_parameter", id: "width", value: { parameter: "w" } }],
  checks: [{ measurement: { kind: "size", axis: "y" }, max: 30 }],
};

async function emptyDesign(t) {
  const dataDir = await mkdtemp(join(tmpdir(), "minicad-tools-"));
  const worker = createWorker({ dataDir });
  t.after(async () => {
    await worker.dispose();
    await rm(dataDir, { recursive: true, force: true });
  });
  const { id } = await worker.call("create");
  const sessionId = "modeling";
  await worker.call("bind", { projectId: id, sessionId });
  const tools = new Map(createCadTools(worker.call, sessionId => worker.call("by_session", { sessionId }))
    .map(tool => [tool.name, tool]));
  const invoke = async (name, args) => {
    const tool = tools.get(name);
    const result = await tool.execute(args, { agent: { id: sessionId } });
    assert.deepEqual(JSON.parse(tool.output.render(args, result)[0].text), result);
    return result;
  };
  const initial = await invoke("cad_read_project", {});
  assert.equal(initial.workspace, null);
  assert.equal(initial.head, 0);
  assert.equal((await invoke("cad_read_panel", { modelFile, expectedRevision: 0 })).parameterPanel, null);
  return invoke;
}

async function design(t) {
  const invoke = await emptyDesign(t);
  await invoke("cad_execute", { modelFile, expectedRevision: 0, summary: "基准板", operations: [
    { op: "set_parameter", id: "width", value: 12, unit: "mm" },
    { op: "upsert", id: "plate", name: "板", command: "part.box", inputs: { length: 20, width: { parameter: "width" }, height: 4 } },
    { op: "properties", object: "feature:plate", properties: { material: "40Cr", code: "BP-01" } },
  ] });
  return invoke;
}

test("agent measurements and limits apply to a single request without changing the design", async t => {
  const call = await design(t);
  const measurement = { kind: "size", axis: "y" };
  const { operations } = await call("cad_feature_operations", {});
  assert.ok(!operations.includes("requirement") && !operations.includes("remove_requirement"));
  const before = await call("cad_document", { modelFile });
  assert.equal((await call("cad_measure", { ...target, measurements: [measurement] })).items[0].value, 12);
  const check = max => call("cad_check", { ...target, checks: [{ measurement, max }] });
  assert.equal((await check(10)).passed, false);
  assert.equal((await check(14)).passed, true);
  assert.deepEqual(await call("cad_document", { modelFile }), before);
  assert.equal((await call("cad_read_project", {})).head, 1);
});

test("a workspace program builds from scratch, previews direct edits and round trips an exact model", async t => {
  const call = await emptyDesign(t);
  const start = { modelFile, expectedRevision: 0 };
  const normalized = await call("cad_program", { ...start, source: "return { optional: undefined, x: -0 }" });
  assert.deepEqual(normalized.result, { x: 0 });
  await assert.rejects(call("cad_program", { ...start, source: "return { x: NaN }" }), /non-finite numbers/);
  const { result } = await call("cad_program", { modelFile, expectedRevision: 0, source: `
    const source = "function build(p,cad){return cad.Box(p.length,10,4).named('板')}";
    const preview = await workspace.trialBuild(source, { parameters: { length: 12 } });
    const plate = await workspace.build(source, "底板", { parameters: { length: 20 } });
    const move = await plate.trialDirect([{ op: "translate", by: [4,0,0] }]);
    const saved = await plate.commit(move.runId, "移动底板");
    const { path } = await saved.export("smp");
    const check = await saved.trialImport(path);
    const imported = await saved.importModel(path, "回读底板");
    const numbered = await imported.setGeometryIdFormat({ faceFormat: "F-{n:3}" }, "更新面编号");
    return { initial: preview.metrics.volume, imported: check.metrics.volume, revision: numbered.revision,
      format: (await numbered.project()).design.geometryIds.faceFormat, op: workspace.editOperations("translate").op };
  ` });
  assert.ok(Math.abs(result.initial - 480) < 1e-5);
  assert.ok(Math.abs(result.imported - 800) < 1e-5);
  assert.equal(result.revision, 4);
  assert.equal(result.format, "F-{n:3}");
  assert.equal(result.op, "translate");
});

test("public tools read a session, inspect properties and change an independent panel without moving selection", async t => {
  const call = await design(t);
  const api = await call("cad_api", { topic: "workspace", symbol: "Workspace.readPanel" });
  assert.match(api.declarations, /readPanel\(\)/);
  await assert.rejects(call("cad_execute", { ...target, summary: "保留标识", operations: [
    { op: "upsert", id: "base", name: "基座", command: "part.box", inputs: { length: 10, width: 10, height: 2 } },
  ] }), error => error.code === "RESERVED_FEATURE_ID" && error.message.includes("base") && !error.message.includes("stderr"));
  assert.ok((await call("cad_feature_operations", {})).operations.includes("properties"));
  assert.ok((await call("cad_feature_operations", { op: "properties" })).schema.required.includes("object"));
  const { schema } = await call("cad_feature_operations", { op: "set_parameter" });
  assert.equal(schema.properties.constraints, undefined);
  const graph = await call("cad_graph", { modelFile, root: "parameter:width" });
  assert.equal(graph.nodes.find(n => n.key === "feature:plate").properties.material, "40Cr");
  const face = (await call("cad_query", { ...target, kind: "faces" })).items[0];
  const trace = await call("cad_trace", { ...target, reference: face.id });
  assert.equal(trace.status, "resolved");
  assert.deepEqual(trace.independent, ["width"]);
  assert.equal(trace.features[0].id, "plate");
  const pub = await call("cad_publish_panel", { ...target, panel });
  const branch = await call("cad_workspace", { ...target, action: "fork", name: "加宽" });
  const scope = { modelFile: branch.modelFile, expectedRevision: branch.head };
  const { parameterPanel } = await call("cad_read_panel", scope);
  assert.deepEqual(parameterPanel.values, { w: 12 });
  assert.deepEqual(parameterPanel.featureOperations, panel.featureOperations);
  assert.equal(parameterPanel.fields[0].min, 5);
  assert.equal(parameterPanel.fields[0].max, 50);
  assert.equal(parameterPanel.id, pub.parameterPanel.id);
  const change = { ...scope, panelId: parameterPanel.id, values: { w: 18 } };
  await assert.rejects(call("cad_preview_panel", { ...change, values: {} }), /values.w: required/);
  const trial = await call("cad_preview_panel", change);
  assert.equal(trial.committed, false);
  assert.equal(trial.validation.passed, true);
  assert.equal((await call("cad_document", { modelFile: scope.modelFile, runId: trial.runId })).featureModel.values.width, 18);
  assert.equal((await call("cad_read_project", { modelFile: scope.modelFile })).head, 1);
  const result = await call("cad_apply_panel", change);
  assert.equal(result.head, 2);
  assert.deepEqual(result.review, trial.review);
  assert.equal(result.review.adjustments[0].label.zh, "板宽");
  assert.equal(result.review.parameters[0].id, "width");
  assert.equal(result.parameterPanel.fields[0].value, 18);
  assert.ok(Math.abs(result.metrics.volume - 1440) < 1e-5);
  const saved = await call("cad_read_project", { modelFile: scope.modelFile });
  assert.equal(saved.revisions[0].actor, "agent");
  assert.equal(saved.selectedModelFile, modelFile);
  assert.equal(saved.models.find(m => m.modelFile === modelFile).workspace, null);
  assert.equal((await call("cad_read_project", {})).design.metrics.sizeY, 12);
  await assert.rejects(call("cad_apply_panel", change), /REVISION_CONFLICT/);
  assert.equal((await call("cad_apply_panel", { ...change, expectedRevision: 2 })).committed, false);
  await assert.rejects(call("cad_apply_panel", { ...change, expectedRevision: 2, values: { w: 40 } }),
    error => error.message.includes('"passed":false') && !error.message.includes("stderr"));
  assert.equal((await call("cad_read_project", { modelFile: scope.modelFile })).head, 2);
  for (const action of ["archive", "reopen"]) {
    const project = await call("cad_workspace", { ...scope, expectedRevision: 2, action });
    assert.equal(project.modelFile, scope.modelFile);
    assert.equal(project.workspace.archived, action === "archive");
    assert.equal(project.selectedModelFile, modelFile);
  }
});

test("replacing a panel at the same revision invalidates old adjustments and pending commits", async t => {
  const call = await design(t);
  const { parameterPanel } = await call("cad_publish_panel", { ...target, panel });
  const change = { ...target, panelId: parameterPanel.id, values: { w: 16 } };
  const { runId } = await call("cad_preview_panel", change);
  const replacement = await call("cad_publish_panel", { ...target, panel });
  await assert.rejects(call("cad_apply_panel", change), /PANEL_CONFLICT/);
  await assert.rejects(call("cad_commit", { ...target, runId, summary: "旧面板" }), /PANEL_CONFLICT/);
  await assert.rejects(call("cad_workspace", { ...target, action: "fork", runId }), /PANEL_CONFLICT/);
  const latest = await call("cad_read_project", {});
  assert.equal(latest.head, 1);
  assert.equal(latest.models.length, 1);
  assert.equal(latest.parameterPanel.id, replacement.parameterPanel.id);
});

test("a public workspace program publishes, measures, branches, commits, restores and reopens a panel", async t => {
  const call = await design(t);
  const { result } = await call("cad_program", { ...target, parameters: { panel }, source: `
    await workspace.publishPanel(parameters.panel);
    const { parameterPanel: p } = await workspace.readPanel();
    const t = await workspace.previewPanel(p.id, { w: 20 });
    const diff = await workspace.compareTrial(t.runId);
    const branch = await workspace.fork({ name: "加宽", runId: t.runId });
    const saved = await workspace.commit(t.runId, "修改宽度");
    const edited = await branch.applyPanel(p.id, { w: 24 });
    const before = await edited.undo();
    const after = await before.redo();
    await after.archive();
    const reopened = await saved.open(branch.modelFile);
    await reopened.reopen();
    const project = await reopened.project();
    return { added: diff.added.volume, branch: project.design.metrics.sizeY, author: project.revisions[0].actor,
      archived: project.workspace.archived, original: (await saved.readPanel()).parameterPanel.values.w,
      prior: (await before.document()).featureModel.values.width, selected: project.selectedModelFile };
  ` });
  assert.ok(Math.abs(result.added - 640) < 1e-5);
  assert.equal(result.prior, 20);
  assert.equal(result.branch, 24);
  assert.equal(result.original, 20);
  assert.equal(result.author, "agent");
  assert.equal(result.selected, modelFile);
  assert.equal(result.archived, false);
});

test("public tools limit revision inspection and writes to the requested model", async t => {
  const call = await design(t);
  const fork = await call("cad_workspace", { ...target, action: "fork" });
  await assert.rejects(call("cad_workspace", { ...target, modelFile: fork.modelFile, action: "adopt" }));
  await assert.rejects(call("cad_compare", { modelFile, baseRevision: 1, targetModelFile: fork.modelFile, targetRevision: 1 }));
  const edited = await call("cad_execute", { ...target, summary: "加宽",
    operations: [{ op: "set_parameter", id: "width", value: 16 }] });
  assert.equal(edited.head, 2);
  const diff = await call("cad_compare", { modelFile, baseRevision: 1, targetRevision: 2 });
  assert.ok(Math.abs(diff.added.volume - 320) < 1e-5);
  assert.equal((await call("cad_read_project", { modelFile: fork.modelFile })).head, 1);
});

test("an external workspace script can edit a registered model without importing the kernel", async t => {
  const dataDir = await mkdtemp(join(tmpdir(), "minicad-workspace-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const worker = createWorker({ dataDir });
  const { id: projectId } = await worker.call("create").finally(worker.dispose);
  const project = { dataDir, projectId, modelFile };
  const branch = await withWorkspace(project, async base => {
    const plate = await base.editDirect([{ op: "box", size: [20, 10, 4], name: "底板" }], "底板");
    const fork = await plate.fork({ name: "独立工作空间" });
    return fork.modelFile;
  });
  const result = await withWorkspace({ ...project, modelFile: branch }, branch => branch.project());
  assert.equal(result.modelFile, branch);
  assert.equal(result.selectedModelFile, modelFile);
  assert.equal(result.head, 1);
  assert.ok(Math.abs(result.design.metrics.volume - 800) < 1e-5);
});
