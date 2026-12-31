import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as cad from "@classcad/smlibwasm";
import { Store } from "../src/kernel/store.js";
import { createWorker } from "../src/host/worker.js";
import { createWorkspace } from "dsh-minicad/workspace";
import { nextGeometryAnnotation, serializeGeometryAnnotation } from "../src/shared/geometry-annotations.js";

const set = (id, value) => ({ op: "set_parameter", id, value });
const feature = (id, command, inputs) => ({ op: "upsert", id, name: id, command, inputs });
const block = feature("block", "part.box", { length: { parameter: "length" }, width: 15, height: 10 });
const measurement = { kind: "size", axis: "x" };
const initial = [
  { ...set("width", 10), unit: "mm" },
  set("length", { expression: "width * 2" }), block,
];
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "minicad-engineering-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const project = await new Store(dir).dispatch("create");
  const call = (method, args) => new Store(dir).dispatch(method, { projectId: project.id, preserveSelection: true, ...args });
  const base = createWorkspace(call, { modelFile: "model.smp", expectedRevision: 0 });
  return { call, base, dir, project };
}

test("geometry references, source features and measured changes stay scoped to the selected member and revision", async t => {
  const { base, call } = await fixture(t);
  const first = await base.edit([...initial, set("diameter", 4), set("radius", { expression: "diameter / 2" }),
    feature("seed", "part.hole", { radius: { parameter: "radius" }, depth: 8 }),
    feature("pattern", "part.polar", { body: "@seed", count: 4, radius: 5 }),
    feature("cut", "part.cut", { body: "@block", tool: ["@pattern"] }),
    feature("colored", "select.colored", { body: "@cut", faces: { ref: "cut", kind: "faces", selector: {} }, color: "red" }),
    feature("pin", "part.cylinder", { radius: 2, height: 8 }),
    feature("spare", "part.translate", { body: "@pin", by: [30, 0, 0] }),
    feature("pair", "part.compound", { bodies: ["@colored", "@spare"] }),
  ], "孔阵列");
  const [plate] = (await first.geometry("parts")).items;
  const face = (await first.geometry("faces")).items.find(item => item.part === plate.id && item.type === "cylinder");
  const edge = (await first.geometry("edges")).items.find(item => item.part === plate.id && item.type === "circle");
  const annotation = await call("geometry_annotation", { expectedRevision: 1, objectId: plate.objectId });
  assert.equal(annotation.kind, "object");
  assert.equal(annotation.partId, plate.id);
  assert.deepEqual(nextGeometryAnnotation(serializeGeometryAnnotation(annotation)).data, annotation);
  assert.equal((await call("geometry_annotation", { expectedRevision: 1, reference: face.id })).objectId, plate.objectId);
  await assert.rejects(call("geometry_annotation", { expectedRevision: 1, objectId: "missing" }));
  const trace = await first.trace(face.id);
  assert.equal(trace.status, "resolved");
  assert.equal(trace.partId, plate.id);
  assert.deepEqual(trace.independent, ["diameter"]);
  assert.ok(trace.features.some(f => f.id === "seed"));
  assert.ok(!trace.features.some(f => f.id === "colored"));
  assert.equal((await first.trace(edge.id)).objectId, plate.objectId);
  assert.deepEqual((await first.graph("parameter:diameter")).dependentParts, [plate.id]);
  await assert.rejects(first.trial([set("diameter", 5)]), e => e.details?.featureId === "cut");
  const operations = [set("diameter", 4.5)];
  const preview = await call("execute", { expectedRevision: 1, operations, commit: false, fromWorkbench: true, scene: true });
  const trial = await first.trial(operations);
  assert.deepEqual(preview.review, trial.review);
  assert.equal(trial.review.baseRevision, 1);
  assert.equal(trial.review.parameters[0].to, 4.5);
  const width = { ...measurement, target: { part: plate.id, one: true } };
  assert.equal((await first.measure([width], trial.runId)).items[0].value, 20);
  assert.ok(Math.abs(trial.review.patterns[0].clearance - (Math.sqrt(50) - 4.5)) < 1e-6);
  assert.deepEqual(trial.review.parts.map(p => p.id), [plate.id]);
  const candidate = (await first.geometry("faces", {}, trial.runId)).items.find(item => item.part === plate.id && item.type === "cylinder");
  assert.deepEqual((await first.trace(candidate.id, trial.runId)).independent, ["diameter"]);
  await assert.rejects(first.trace(candidate.id));
  const comparison = await first.compareTrial(trial.runId);
  assert.deepEqual(comparison.changedParts.map(p => p.id), [plate.id]);
  assert.equal((await call("get")).head, 1);
  const saved = await first.commit(trial.runId, "扩孔");
  assert.deepEqual((await call("get")).design.review, trial.review);
  await assert.rejects(first.trace(face.id));
  await assert.rejects(saved.trace(face.id));
  await assert.rejects(call("geometry_annotation", { expectedRevision: 1, objectId: plate.objectId }));
});

test("direct solids support object references without attributing features", async t => {
  const { base, call } = await fixture(t);
  const plate = await base.editDirect([{ op: "box", name: "底板", size: [60, 40, 6] }], "底板");
  const { ranges } = await call("scene", { expectedRevision: 1 });
  const [face] = (await plate.geometry("faces")).items;
  const trace = await plate.trace(face.id);
  assert.equal(trace.status, "untracked");
  assert.equal(trace.objectId, ranges[0].id);
  const ref = await call("geometry_annotation", { expectedRevision: 1, objectId: trace.objectId });
  assert.equal(ref.label, "底板");
});

test("old measurement and parameter limits are ignored on load and omitted from trials and new revisions", async t => {
  const { base, dir, project } = await fixture(t);
  const first = await base.edit(initial, "板");
  const { folder, state } = new Store(dir).snapshot(project.id, 1);
  const rule = { id: "limit", target: "block", check: { measurement, max: 10 } };
  state.featureModel.parameters.find(p => p.id === "width").constraints = { max: 10 };
  state.featureModel.requirements = [{ ...rule, status: "failed" }];
  state.review.measurements = [{ id: rule.id, status: "failed" }];
  const original = JSON.stringify(state);
  const history = join(folder, "state.json");
  const working = join(project.directory, "model.state.json");
  await writeFile(history, original);
  await writeFile(working, original);
  for (const op of ["requirement", "remove_requirement"]) {
    assert.ok(!first.featureOperations().operations.includes(op));
    await assert.rejects(first.validate([op === "requirement" ? { op, ...rule } : { op, id: rule.id }]));
  }
  const { featureModel } = await first.document();
  assert.equal(featureModel.requirements, undefined);
  assert.equal(featureModel.parameters.find(p => p.id === "width").constraints, undefined);
  assert.equal((await first.project()).design.review.measurements, undefined);
  assert.ok(!(await first.graph()).nodes.some(node => node.kind === "requirement"));
  const trial = await first.trial([set("width", 16)]);
  assert.equal(trial.review.measurements, undefined);
  assert.equal(trial.requirements, undefined);
  const second = await first.commit(trial.runId, "调整宽度");
  assert.equal((await second.measure([measurement])).items[0].value, 32);
  const current = JSON.parse(await readFile(working, "utf8"));
  assert.equal(current.featureModel.requirements, undefined);
  assert.equal(current.featureModel.parameters.find(p => p.id === "width").constraints, undefined);
  assert.equal(current.review.measurements, undefined);
  assert.equal(await readFile(history, "utf8"), original);
});

test("engineering graph preserves identities and on-demand checks use the requested revision", async t => {
  const { base, call } = await fixture(t);
  const first = await base.edit(initial, "板");
  const graph = await first.graph("parameter:width");
  assert.ok(graph.downstream.includes("feature:block"));
  const a = (await first.document()).featureModel;
  const checks = [{ measurement, max: 25 }];
  assert.equal((await first.measure([measurement])).items[0].value, 20);
  assert.equal((await first.check(checks)).passed, true);
  const second = await first.edit([set("width", 16), { op: "properties", object: "feature:block", properties: { material: "Al" } }], "加宽");
  const b = (await second.document()).featureModel;
  assert.equal((await second.check(checks)).passed, false);
  assert.equal((await second.check([{ measurement, max: 32 }])).passed, true);
  assert.equal(b.parameters[0].unit, "mm");
  assert.equal(b.parameters[0].uid, a.parameters[0].uid);
  assert.equal(b.objects[0].id, a.objects[0].id);
  assert.equal((await second.graph(a.features[0].uid)).nodes.find(n => n.key === "feature:block").properties.material, "Al");
  const third = await second.edit([{ op: "remove_feature", id: "block" }, block], "重建对象");
  assert.equal((await third.measure([measurement])).items[0].value, 32);
  await assert.rejects(first.measure([measurement]), { code: "REVISION_CONFLICT" });
  assert.equal((await call("get")).head, 3);
});

test("independent edits, historical forks, archive and STEP preserve the original workspace", async t => {
  const { base, call } = await fixture(t);
  const original = await base.edit(initial, "原版");
  const trial = await original.trial([set("width", 12)]);
  const fork = await original.fork({ name: "A", runId: trial.runId });
  assert.equal((await fork.document()).featureModel.values.width, 12);
  const b = await original.fork({ name: "B" });
  const modified = await fork.edit([set("width", 17)], "增大");
  const c = await modified.edit([set("width", 18)], "调整");
  assert.equal((await call("get")).head, 1);
  assert.equal((await b.document()).featureModel.values.width, 10);
  assert.equal((await modified.compareRevision(c.revision)).targetRevision, 3);
  const updated = await original.edit([set("width", 14)], "修改宽度");
  assert.equal((await updated.document()).featureModel.values.width, 14);
  await assert.rejects(original.edit([set("width", 8)], "修改宽度"), { code: "REVISION_CONFLICT" });
  const historical = await updated.fork({ revision: 1 });
  assert.equal((await historical.document()).featureModel.values.width, 10);
  await historical.archive();
  assert.ok((await call("get")).models.find(m => m.modelFile === historical.modelFile).workspace.archived);
  const exported = await c.export("step");
  const shape = cad.fromStep(await readFile(exported.path, "utf8"));
  assert.ok(shape.isValid());
  assert.ok(Math.abs(shape.volume - 5400) < 1e-5);
  shape.dispose();
});

test("batch evaluation and worker programs isolate failures and preserve the source", async t => {
  const { base, call, project, dir } = await fixture(t);
  const first = await base.edit(initial, "原版");
  const options = { requests: [{ command: "measure.volume", inputs: { body: "@block" } }], measurements: [measurement], checks: [{ measurement, max: 25 }] };
  const batch = await first.evaluate([8, -1, 16, 8].map(width => ({ parameters: { width } })), options);
  assert.ok(Math.abs(batch.items[0].results[0].value - 2400) < 1e-6);
  assert.equal(batch.items[1].error.code, "INVALID_COMMAND_INPUT");
  assert.equal(batch.items[2].measurements[0].value, 32);
  assert.equal(batch.items[2].validation.passed, false);
  assert.ok(batch.items[3].featureChanges.reusedFeatureIds.includes("block"));
  const worker = createWorker({ dataDir: dir });
  t.after(() => worker.dispose());
  const run = await worker.call("program", { projectId: project.id, modelFile: "model.smp", expectedRevision: 1,
    source: `const fork = await workspace.fork({ name: "script" });
      const branch = await fork.edit([{ op: "set_parameter", id: "width", value: 14 }], "编辑");
      const batch = await branch.evaluate([{ parameters: { width: 20 } }]);
      return { file: branch.modelFile, volume: batch.items[0].metrics.volume };` });
  assert.ok(Math.abs(run.result.volume - 6000) < 1e-6);
  assert.equal((await call("get", { modelFile: run.result.file })).head, 2);
  assert.equal((await call("get")).head, 1);
});

test("derived faces survive dimensional changes and failed references identify dependents", async t => {
  const { base, call } = await fixture(t);
  const cut = feature("cut", "part.cut", { body: "@block", tool: "@drill" });
  const first = await base.edit([...initial, feature("drill", "part.cylinder", { radius: 2, height: 30 }), cut,
    feature("color", "select.colored", { body: "@cut", faces: { ref: "cut", kind: "faces", derivedFrom: "@drill" }, color: "red" })], "钻孔");
  const second = await first.edit([set("width", 15)], "加宽");
  const model = (await second.document()).featureModel;
  const trace = model.features.at(-1).evolution[0];
  assert.equal(trace.indices.length, 1);
  assert.ok(trace.indices[0] >= 0);
  assert.ok((await second.graph("feature:drill")).downstream.includes("feature:color"));
  await assert.rejects(second.edit([feature("drill", "part.cylinder", { radius: -1, height: 30 })], "失败"),
    error => error.details.featureId === "drill" && error.details.downstream.includes("feature:color"));
  assert.equal((await call("get")).head, 2);
});

test("component identity and property names follow members across reorder", async t => {
  const { base, call } = await fixture(t);
  const group = bodies => feature("pair", "part.compound", { bodies });
  const first = await base.edit([...initial, feature("other", "part.translate", { body: "@block", by: [40, 0, 0] }),
    group(["@block", "@other"])], "组合");
  const original = (await call("get")).design.parts;
  assert.deepEqual(original.map(part => part.name), ["block", "other"]);
  const uid = original[0].id;
  const second = await first.edit([
    { op: "properties", object: "feature:block", properties: { material: "40Cr" } },
    { op: "properties", object: "part:" + uid, properties: { name: "左侧", code: "GR-01" } },
    group(["@other", "@block"]),
  ], "换序");
  const result = await call("get");
  assert.equal(result.design.parts[1].id, uid);
  assert.equal(result.design.parts[1].name, "左侧");
  const [other, left] = (await second.geometry("parts")).items;
  assert.equal(other.properties.code, undefined);
  assert.deepEqual(left.properties, { name: "左侧", code: "GR-01", material: "40Cr" });
  assert.deepEqual(left.parameterIds, ["length", "width"]);
  assert.deepEqual(left.featureIds, ["pair", "block"]);
  const title = { zh: "宽度", en: "Width" };
  const { parameterPanel } = await second.publishPanel({ title,
    fields: [{ key: "w", label: title, type: "number", value: 10 }],
    featureOperations: [set("width", { parameter: "w" })] });
  const trial = await second.trial([{ op: "properties", object: uid, properties: { code: "GR-02" } }]);
  assert.equal((await second.document(trial.runId)).objects.find(o => o.id === uid).properties.code, "GR-02");
  const third = await second.commit(trial.runId, "修改代号");
  const fourth = await third.applyPanel(parameterPanel.id, { w: 15 }, "调整宽度");
  const doc = await fourth.document();
  const member = doc.objects.find(o => o.id === uid);
  assert.deepEqual(member.properties, { ...left.properties, code: "GR-02" });
  const graph = await fourth.graph("part:" + uid);
  assert.deepEqual(graph.nodes.find(n => n.key === graph.focus).properties, member.properties);
  assert.equal((await fourth.measure([{ ...measurement, target: { part: uid, one: true } }])).items[0].value, 30);
  await assert.rejects(fourth.edit([{ op: "properties", object: uid, properties: { code: 12 } }], "无效代号"));
});

test("direct properties survive panel and direct edits without creating a feature document", async t => {
  const { base } = await fixture(t);
  const first = await base.build(`function build(p,cad) {
    return cad.assembly([{id:"rail",name:"导轨",properties:{code:"GR-01"},shape:cad.Box(10,8,4)}]);
  }`, "导轨");
  const title = { zh: "长度", en: "Length" };
  const { parameterPanel } = await first.publishPanel({ title, part: "rail",
    fields: [{ key: "length", label: title, type: "number", value: 10 }],
    source: "function build(p,cad) { return cad.Box(p.length,8,4).named('导轨') }" });
  const second = await first.edit([
    { op: "properties", object: "part:rail", properties: { name: "左导轨", material: "40Cr" } },
  ], "设置材料");
  const third = await second.applyPanel(parameterPanel.id, { length: 20 }, "改长");
  const fourth = await third.editDirect([{ op: "translate", part: "rail", by: [1, 0, 0] }], "移动");
  const doc = await fourth.document();
  assert.equal(doc.featureModel, null);
  assert.equal((await fourth.measure([measurement])).items[0].value, 20);
  assert.deepEqual(doc.objects[0].properties, { name: "左导轨", material: "40Cr", code: "GR-01" });
  assert.deepEqual((await fourth.geometry("parts")).items[0].properties, doc.objects[0].properties);
  const fifth = await fourth.edit([{ op: "properties", object: "base:rail", properties: { material: null } }], "清除材料");
  const cleared = await fifth.document();
  assert.deepEqual(cleared.objects[0].properties, { name: "左导轨", code: "GR-01" });
});

test("a standalone direct solid retains object fields and only enforces checks requested for the edit", async t => {
  const { base } = await fixture(t);
  const first = await base.build("function build(p,cad) { return cad.Box(10,8,4).named('板') }", "板");
  const [{ id }] = (await first.document()).objects;
  const edits = [
    { op: "properties", object: id, properties: { name: "底板", material: "45 钢", code: "BP-01" } },
  ];
  const preview = await first.validate(edits);
  assert.equal(preview.committed, false);
  const second = await first.edit(edits, "标注底板");
  const move = [{ op: "translate", by: [1, 0, 0] }];
  await assert.rejects(second.editDirect(move, "限制长度", [{ measurement, max: 9 }]), error => !error.validation.passed);
  const next = await second.editDirect(move, "移动");
  const doc = await next.document();
  assert.equal(doc.objects[0].name, "底板");
  assert.equal(doc.objects[0].properties.code, "BP-01");
  assert.equal((await next.measure([measurement])).items[0].value, 10);
  assert.equal((await next.graph(id)).nodes.find(node => node.uid === id).properties.material, "45 钢");
});

test("a saved topology reference follows both halves of a divided top face", async t => {
  const { base, call } = await fixture(t);
  const first = await base.edit([...initial, set("slotWidth", 8),
    feature("tool", "part.box", { length: 3, width: { parameter: "slotWidth" }, height: 6 }),
    feature("slot", "part.translate", { body: "@tool", by: [0, 0, 5] }),
    feature("cut", "part.cut", { body: "@block", tool: "@slot" }),
    feature("color", "select.colored", { body: "@cut", faces: { ref: "cut", kind: "faces",
      derivedFrom: { ref: "block", kind: "faces", selector: { position: "top" } } }, color: "red" }),
  ], "开槽");
  const changed = await call("execute", { expectedRevision: first.revision, operations: [set("slotWidth", 20)] });
  const trace = changed.diagnostics.featureChanges.topology.find(item => item.after?.mode === "derivedFrom");
  assert.equal(trace.before.indices.length, 1);
  assert.equal(trace.after.indices.length, 2);
  assert.equal(new Set(trace.after.indices).size, 2);
  const graph = await call("graph", { root: "topology:" + trace.uid });
  assert.ok(graph.downstream.includes("feature:color"));
  assert.ok(graph.upstream.includes("feature:block"));
});

test("a fork rebases the panel recipe and native limits remain independent of widget types", async t => {
  const { base, call } = await fixture(t);
  const first = await base.edit([...initial, set("offset", 2)], "基准");
  const second = await first.edit([set("width", 12)], "修改");
  const title = { zh: "偏移", en: "Offset" };
  await call("publish_panel", { modelFile: "model.smp", expectedRevision: 2, panel: { title,
    fields: [{ key: "o", label: title, type: "integer", min: 1, max: 8, value: 2 }],
    featureOperations: [set("offset", { parameter: "o" })], checks: [{ measurement, expected: 24 }] } });
  const branch = await second.fork({ name: "panel" });
  const project = await call("get", { modelFile: branch.modelFile });
  const applied = await call("apply_panel", { modelFile: branch.modelFile, expectedRevision: 1,
    panelId: project.parameterPanel.id, values: { o: 5 } });
  assert.equal(applied.design.featureModel.values.offset, 5);
  const result = await call("execute", { modelFile: branch.modelFile, expectedRevision: 2, operations: [set("offset", -0.5)] });
  assert.equal(result.design.featureModel.values.offset, -0.5);
  assert.equal((await second.document()).featureModel.values.offset, 2);
});

test("instance references keep the selected member when locations reorder", async t => {
  const { base } = await fixture(t);
  const points = [[-25,0,0], [25,0,0]];
  const copies = points => feature("copies", "part.locations", { body: "@block", points });
  const first = await base.edit([...initial, copies(points), feature("result", "part.translate", { body: { ref: "copies", item: 0 }, by: [1,0,0] })], "阵列");
  const next = await first.edit([copies(points.toReversed())], "重排");
  const request = [{ command: "measure.bbox", inputs: { body: "@result" } }];
  const result = await next.query(request);
  assert.equal(result.results[0].value.min[0], -34);
  await assert.rejects(next.edit([copies([points[1]])], "移除引用对象"), { code: "INSTANCE_MISSING" });
});

test("programmable edits keep a pinned direct solid across fork, trial, commit, restore and export", async t => {
  const { base, call } = await fixture(t);
  const plate = await base.editDirect([{ op: "box", name: "底板", size: [60, 40, 6] }], "底板");
  const bored = await plate.edit([set("radius", 3),
    feature("tool", "part.cylinder", { radius: { parameter: "radius" }, height: 12 }),
    feature("bore", "part.cut", { body: "@base", tool: "@tool" })], "钻孔");
  const branch = await bored.fork({ name: "孔径" });
  assert.equal((await branch.commands({ command: "part.cut" }))[0].id, "part.cut");
  assert.equal((await branch.context("tool")).downstream[0], "bore");
  const trial = await branch.trial([set("radius", 5)]);
  const check = { measurement: { kind: "count", entityKind: "holes" }, expected: 1 };
  assert.equal((await branch.check([check], trial.runId)).passed, true);
  assert.equal((await branch.geometry("holes", {}, trial.runId)).items[0].hole.diameter, 10);
  assert.ok(Math.abs((await branch.measure([measurement], trial.runId)).items[0].value - 60) < 1e-6);
  const edited = await branch.commit(trial.runId, "扩孔", [check]);
  const next = await edited.edit([set("radius", 4)], "孔径 8");
  const file = await next.export("step");
  const shape = cad.fromStep(await readFile(file.path, "utf8"));
  assert.ok(Math.abs(shape.volume - (2400 - Math.PI * 16) * 6) < 1e-5);
  shape.dispose();
  const restored = await next.restore(branch.revision);
  assert.equal((await restored.document()).featureModel.values.radius, 3);
  assert.equal((await bored.project()).head, bored.revision);
  const api = await call("api", { topic: "workspace", symbol: "Workspace.evaluate" });
  assert.match(api.declarations, /evaluate\(cases:/);
});
