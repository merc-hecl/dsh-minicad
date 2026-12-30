import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { unzipSync } from "fflate";
import * as cad from "@classcad/smlibwasm";
import { createWorkspace } from "dsh-minicad/workspace";
import { Store } from "../src/kernel/store.js";

const set = (id, value) => ({ op: "set_parameter", id, value });
const feature = (id, command, inputs) => ({ op: "upsert", id, name: id, command, inputs });
const properties = (object, fields) => ({ op: "properties", object, properties: fields });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);
const design = [
  { ...set("length", 30), unit: "mm", properties: { basis: "caliper" } },
  set("offset", 20),
  feature("support", "part.box", { length: { parameter: "length" }, width: 20, height: 6 }),
  feature("blank", "part.box", { length: 8, width: 12, height: 10 }),
  feature("obstacle", "part.translate", { body: "@blank", by: [{ parameter: "offset" }, 0, 0] }),
  feature("layout", "part.compound", { bodies: ["@support", "@obstacle"] }),
  properties("feature:obstacle", { reference: true }),
];

async function empty(t) {
  const dataDir = await mkdtemp(join(tmpdir(), "minicad-delivery-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const store = new Store(dataDir);
  const project = await store.dispatch("create", { sessionId: "original" });
  const call = (method, args) => store.dispatch(method, { ...args, projectId: project.id });
  const start = createWorkspace(call, { modelFile: project.modelFile, expectedRevision: 0 });
  return { start, call, project, dataDir };
}

async function fixture(t) {
  const { start, call, project, dataDir } = await empty(t);
  const first = await start.edit(design, "assembly");
  const [support, obstacle] = (await first.project()).design.parts;
  return { first, call, project, support, obstacle, dataDir };
}

test("delivery scope excludes reference solids, retains dimensions and supports explicit overrides", async t => {
  const { first, support, obstacle } = await fixture(t);
  const { product } = await first.document();
  assert.equal(product.count, 1);
  assert.equal(product.references, 1);
  near(product.volume, 3600);
  const step = await first.export("step");
  const all = await first.export("step", undefined, "all");
  assert.notEqual(step.path, all.path);
  assert.equal(all.report.readback.solids, 2);
  assert.deepEqual(step.report.excluded.map(o => o.id), [obstacle.id]);
  const read = cad.fromStep(await readFile(step.path, "utf8"));
  try { near(read.volume, 3600); } finally { read.dispose(); }
  const stl = await first.export("stl");
  assert.deepEqual(stl.report.readback.size, [30, 20, 6]);
  assert.equal(stl.report.readback.closed, true);
  const explicit = await first.export("step", obstacle.id);
  assert.deepEqual(explicit.report.readback.size, [8, 12, 10]);
  assert.deepEqual(explicit.report.excluded.map(o => o.id), [support.id]);
  await assert.rejects(first.edit([properties(support.id, { reference: "false" })], "invalid"));
  const none = await first.edit([properties(support.id, { reference: true })], "references");
  await assert.rejects(none.export("step"), /No non-reference/);
  assert.equal((await none.export("step", undefined, "all")).report.readback.solids, 2);
});

test("direct models retain their panel, saved checks and reference status through previews and adoption", async t => {
  const { start, call } = await empty(t);
  const first = await start.build("function build(p,cad){return cad.Box(12,8,4).named('blank')}", "blank");
  const title = { zh: "长度", en: "Length" };
  const { parameterPanel } = await first.publishPanel({ title, fields: [{ key: "length", label: title, type: "number", value: 12 }],
    source: "function build(p,cad){return cad.Box(p.length,8,4).named('blank')}" });
  const [{ id }] = (await first.document()).objects;
  const current = await first.edit([properties(id, { reference: true }),
    { op: "set_check", id: "extent", check: { measurement: { kind: "size", axis: "x" }, max: 14 } },
  ], "inspect");
  const panelId = parameterPanel.id, values = { length: 16 };
  const preview = await call("preview_panel", { modelFile: current.modelFile, expectedRevision: current.revision, panelId, values, fromWorkbench: true });
  assert.equal(preview.inspection.items[0].status, "failed");
  const trial = await current.previewPanel(panelId, values);
  assert.deepEqual(trial.inspection, preview.inspection);
  const option = await current.fork({ runId: trial.runId, name: "longer" });
  assert.deepEqual((await current.options()).map(o => o.checks[0].value), [12, 16]);
  const adopted = await option.adopt("adopt longer");
  const doc = await adopted.document();
  assert.equal(doc.featureModel, null);
  assert.equal(doc.product.count, 0);
  assert.equal(doc.product.references, 1);
  assert.equal(doc.inspection.items[0].value, 16);
  assert.equal((await adopted.export("step", undefined, "all")).report.readback.size[0], 16);
  const shorter = await option.applyPanel(panelId, { length: 13 }, "shorter");
  assert.equal((await shorter.document()).inspection.items[0].status, "passed");
  assert.equal((await adopted.document()).inspection.items[0].status, "failed");
  await assert.rejects(shorter.adopt("stale"), { status: 409 });
});

test("saved checks follow edits, preview and batch evaluation without blocking research variants", async t => {
  const { first, call, support, obstacle } = await fixture(t);
  const inspection = (id, measurement, max) => ({ op: "set_check", id, check: { measurement, max, basis: "drawing" } });
  const withChecks = await first.edit([
    inspection("width", { kind: "size", target: { part: support.id, one: true }, axis: "x" }, 31),
    inspection("overlap", { kind: "interference_volume", from: support.id, to: obstacle.id }, 0),
    inspection("missing", { kind: "clearance", from: support.id, to: "missing" }, 1),
  ], "check");
  const snapshot = await withChecks.document();
  const statuses = result => result.inspection.items.map(item => item.status);
  assert.deepEqual(statuses(snapshot), ["passed", "passed", "unresolved"]);
  const operations = [set("length", 36)];
  const target = { modelFile: first.modelFile, expectedRevision: withChecks.revision, operations, fromWorkbench: true };
  const preview = await call("execute", { ...target, commit: false });
  assert.deepEqual(statuses(preview), ["failed", "failed", "unresolved"]);
  const trial = await withChecks.trial(operations);
  assert.deepEqual(statuses(trial), statuses(preview));
  assert.equal((await withChecks.project()).head, 2);
  const batch = await withChecks.evaluate([{ parameters: { length: 30 } }, { parameters: { length: 36 } }]);
  assert.deepEqual(batch.items.map(statuses), [statuses(snapshot), statuses(trial)]);
  const third = await call("execute", { ...target, summary: "resize" });
  const loaded = await withChecks.open(first.modelFile);
  assert.deepEqual(statuses(third.design), statuses(trial));
  const context = await loaded.context();
  assert.equal(context.committed.actor, "user");
  assert.equal(context.committed.changes.parameters[0].to, 36);
  const undo = await loaded.undo();
  assert.deepEqual((await undo.context()).undoneRevisions, [3]);
  assert.deepEqual(statuses(await undo.document()), statuses(snapshot));
  await assert.rejects(loaded.edit(operations, "stale"), { status: 409 });
  const next = await undo.edit([{ op: "remove_check", id: "missing" }, { op: "feedback", text: "verify fit" }], "feedback");
  assert.deepEqual(statuses(await next.document()), ["passed", "passed"]);
  assert.equal((await next.document()).inspection.feedback[0].revision, 2);
  const delta = await first.compare(next);
  near(delta.products.target.volume, 3600);
  assert.equal(delta.inspections.target.feedback[0].text, "verify fit");
});

test("project ZIP restores history, variants, inputs and feedback without caches, original files or sessions", async t => {
  const { first, project, dataDir } = await fixture(t);
  const current = await first.edit([{ op: "feedback", text: "increase clearance" }, set("offset", 21)], "adjust");
  const fork = await current.fork({ name: "alternate" });
  const alternate = await fork.edit([set("length", 32)], "wider");
  const options = await current.options();
  assert.equal(options.length, 2);
  assert.deepEqual(options.find(o => o.name === "alternate").product.size, [32, 20, 6]);
  assert.equal(options.find(o => o.modelFile === current.modelFile).product.references, 1);
  await assert.rejects(first.options(), { status: 409 });
  await mkdir(join(project.directory, "resources"), { recursive: true });
  await writeFile(join(project.directory, "resources", "input.step"), cad.toStep(cad.Box(10, 20, 30)));
  await writeFile(join(project.directory, "unrelated.txt"), "private");
  await assert.rejects(first.export("project"), { status: 409 });
  const archive = await current.export("project");
  const files = unzipSync(await readFile(archive.path));
  const metadata = JSON.parse(Buffer.from(files[".cad-design.json"]));
  assert.notEqual(metadata.id, project.id);
  assert.deepEqual(metadata.sessions, []);
  assert.ok(files["resources/input.step"]);
  assert.ok(!Object.keys(files).some(name => /features\/cache|^exports\/|^\.cad-process|unrelated/.test(name)));
  const destination = join(dataDir, "portable");
  for (const [name, bytes] of Object.entries(files)) {
    const path = join(destination, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }
  await rm(project.directory, { recursive: true });
  const store = new Store(join(dataDir, "independent"));
  const opened = await store.dispatch("open_design", { path: destination });
  assert.equal(opened.workingTreeChanged, false);
  assert.equal(opened.models.length, 2);
  assert.equal(opened.design.inspection.feedback[0].text, "increase clearance");
  const restored = createWorkspace((method, args) => store.dispatch(method, { ...args, projectId: opened.id }),
    { modelFile: opened.modelFile, expectedRevision: opened.head });
  const variant = await restored.open(alternate.modelFile);
  assert.deepEqual(await restored.options(), options);
  assert.equal((await variant.document()).featureModel.values.length, 32);
  assert.equal((await variant.export("step")).report.readback.solids, 1);
  const updated = await restored.edit([set("length", 35)], "rebuild");
  near((await updated.document()).product.volume, 4200);
  assert.equal((await variant.document()).featureModel.values.length, 32);
  assert.equal((await (await updated.restore(1)).document()).featureModel.values.offset, 20);
});
