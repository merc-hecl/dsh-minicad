import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as cad from "@classcad/smlibwasm";
import { withRepairs } from "../src/shared/features.js";
import { featureFields, adjustmentRequest } from "../src/shared/parameter-panel.js";
import { fixture } from "./feature-fixture.mjs";

const feature = (id, command, inputs) => ({ op: "upsert", id, name: id, command, inputs });
const bind = parameter => ({ parameter });
const set = (id, value) => ({ op: "set_parameter", id, value });
const stock = feature("stock", "part.box", { length: 80, width: 50, height: 10 });
const insert = feature("insert", "part.box", { length: 60, width: 25, height: 8 });
const move = body => feature("move", "part.translate", { body, by: [10, 0, 0] });
const holes = async workspace => (await workspace.geometry("holes")).items.map(h => h.hole);
const sizes = async w => (await holes(w)).map(h => Math.round(h.diameter)).sort((a,b) => a-b);

test("a broken input retains its upstream edit and can be repaired and committed via the agent contract", async t => {
  const { start, open, invoke } = await fixture(t);
  const a = await start.edit([stock, insert,
    feature("drill", "part.drill", { body: "@insert", diameter: 6, depth: 4 }), move("@drill")], "drill");
  const target = { modelFile: a.modelFile, expectedRevision: a.revision };
  const edits = [{ op: "remove_feature", id: "insert" }];
  const report = await invoke("cad_validate", { ...target, operations: edits, diagnose: true });
  assert.equal(report.valid, false);
  assert.equal(report.issue.featureId, "drill");
  assert.deepEqual(report.issue.input, { field: "body", path: [], ref: "insert" });
  assert.deepEqual(report.issue.causes, ["feature:insert"]);
  assert.deepEqual(report.issue.affected.map(f => f.id), ["move"]);
  const fix = report.issue.choices.find(c => c.kind === "source" && c.name === "stock");
  const operations = [...edits, ...fix.operations];
  assert.equal((await a.diagnose(operations)).valid, true);
  const trial = await invoke("cad_execute", { ...target, operations, commit: false, summary: "repair" });
  assert.equal(trial.review.edits[0].source, "@stock");
  assert.equal((await a.project()).head, 1);
  await a.commit(trial.runId, "replace source");
  const b = open(2);
  const edge = (await b.graph("feature:drill")).edges.find(e => e.relation === "input" && e.from === "feature:stock");
  assert.deepEqual(edge.inputs, [{ field: "body", path: [], ref: "stock" }]);
  assert.equal((await holes(b))[0].through, false);
  const exported = await b.export("step");
  const solid = cad.fromStep(await readFile(exported.path, "utf8"));
  try {
    assert.ok(solid.isValid());
    assert.ok(Math.abs(solid.volume - (40000 - Math.PI * 9 * 4)) < 1e-5);
  } finally { solid.dispose(); }
  await assert.rejects(a.edit(operations, "stale"), { status: 409 });
  assert.equal((await b.undo()).revision, 1);
});

test("repairing a selected edge changes only its binding, including on repeated repairs", async t => {
  const { start } = await fixture(t);
  const edge = index => ({ ref: "stock", kind: "edges", index });
  const fillet = indices => feature("round", "part.fillet", { body: "@stock", edges: indices.map(edge), radius: 1 });
  const a = await start.edit([stock, fillet([0, 1])], "two edges");
  const original = (await a.document()).featureModel.features.at(-1);
  const change = [fillet([0, 120])];
  const { issue } = await a.diagnose(change);
  assert.equal(issue.code, "REFERENCE_UNRESOLVED");
  assert.deepEqual(issue.input.path, [1]);
  const choice = issue.choices.find(c => c.kind === "geometry" && c.index === 2);
  const saved = await a.edit([...change, ...choice.operations], "repair second edge");
  const after = (await saved.document()).featureModel.features.at(-1);
  assert.deepEqual(after.inputs.edges, [edge(0), edge(2)]);
  const key = Object.keys(original.bindings).find(k => JSON.parse(k)[0] === "edges.0");
  assert.deepEqual(after.bindings[key], original.bindings[key]);
  assert.equal(Object.keys(after.bindings).length, 2);
  const twice = [fillet([120, 121])];
  for (const index of [0, 1]) {
    const failure = await saved.diagnose(twice);
    assert.deepEqual(failure.issue.input.path, [index]);
    twice.push(...failure.issue.choices.find(c => c.index === index).operations);
  }
  assert.equal((await saved.diagnose(twice)).valid, true);
  for (const path of [[-1], [2], ["length"], ["__proto__"]])
    await assert.rejects(saved.edit([{ ...choice.operations[0], path }], "invalid"));
  assert.equal((await saved.project()).head, 2);
});

test("orphaned polar dimensions can be released or transferred without overwriting another local binding", async t => {
  const { start, open } = await fixture(t);
  const a = await start.edit([set("n", 6), set("local", 7), feature("rim", "part.cylinder", { radius: 40, height: 8 }),
    feature("array", "part.drillPolar", { body: "@rim", radius: 28, count: bind("n"), diameter: 4 })], "circle");
  const members = (await a.document()).featureModel.features.at(-1).instances;
  const edit = (index, value) => ({ op: "set_dimension", id: "array", instance: members[index].uid, field: "diameter", value });
  const selected = (await a.geometry("holes")).items.find(h => h.hole.center[0] > 10 && h.hole.center[1] < -10);
  const fields = featureFields(await a.trace(selected.id), "instance");
  const draft = Object.fromEntries(fields.map(f => [f.id, f.key === "diameter" ? bind("local") : f.value]));
  const requestDraft = adjustmentRequest(await a.project(), fields, draft, "zh", false, false);
  assert.deepEqual(requestDraft.args.operations, [edit(5, bind("local"))]);
  const b = await a.edit([...requestDraft.args.operations, edit(0, 5)], "two exceptions");
  const operations = [set("n", 4)];
  const { issue } = await b.diagnose(operations);
  assert.equal(issue.instance, members[5].uid);
  assert.equal(issue.memberIndex, 5);
  assert.deepEqual(issue.choices.filter(c => c.kind === "transfer").map(c => c.index), [1, 2, 3]);
  assert.deepEqual(issue.causes, ["parameter:n"]);
  const reset = issue.choices.find(c => c.kind === "inherit");
  assert.equal((await b.diagnose([...operations, ...reset.operations])).valid, true);
  const request = withRepairs({ method: "execute", args: { operations } }, issue.choices.find(c => c.index === 1).operations);
  const preview = await b.diagnose(request.args.operations);
  assert.deepEqual(preview.review.edits.map(edit => [edit.memberIndex, edit.value]), [[5, null], [1, bind("local")]]);
  const c = await b.edit(request.args.operations, "transfer");
  assert.deepEqual(await sizes(c), [4, 4, 5, 7]);
  const field = (await c.graph("parameter:local")).edges.find(e => e.to === "feature:array").inputs[0];
  assert.equal(field.instance, members[1].uid);
  const d = await open(c.revision).edit([set("local", 8), { op: "rebuild" }], "rebuild");
  assert.deepEqual(await sizes(d), [4, 4, 5, 8]);
});

test("a missing instance in a dependent feature can be redirected to a replacement position", async t => {
  const { start } = await fixture(t);
  const copies = points => feature("copies", "part.locations", { body: "@stock", points });
  const a = await start.edit([stock, copies([[-65,0], [65,0]]), move({ ref: "copies", item: 0 })], "locations");
  const operations = [copies([[110,0], [65,0]])];
  const { issue } = await a.diagnose(operations);
  assert.equal(issue.code, "INSTANCE_MISSING");
  assert.equal(issue.memberIndex, 0);
  assert.deepEqual(issue.choices.map(c => c.center[0]), [110, 65]);
  const b = await a.edit([...operations, ...issue.choices[0].operations], "replace member");
  const c = await b.edit([copies([[65,0], [110,0]])], "reorder");
  const query = await c.query([{ command: "measure.bbox", inputs: { body: "@move" } }]);
  assert.equal(query.results[0].value.min[0], 80);
});

test("parameter bindings, expression chains and feature order provide repair operations before a write", async t => {
  const { start } = await fixture(t);
  const a = await start.edit([set("pitch", 10), set("span", { expression: "pitch * 2" }), set("extra", 18),
    feature("rail", "part.box", { length: bind("span"), width: 8, height: 4 }), move("@rail")], "rail");
  for (const [change, kind] of [
    [{ op: "remove_parameter", id: "pitch" }, "restore"],
    [set("pitch", { expression: "span + 1" }), "restore"],
    [{ op: "remove_parameter", id: "span" }, "parameter"],
    [{ op: "move", id: "rail" }, "move"],
  ]) {
    const issue = (await a.diagnose([change])).issue;
    if (issue.parameter) assert.deepEqual(issue.affected.map(f => f.id), ["rail", "move"]);
    const choice = issue.choices.find(c => c.kind === kind);
    const fixed = await a.diagnose([change, ...choice.operations]);
    assert.equal(fixed.valid, true);
  }
  assert.equal((await a.project()).head, 1);
});

test("a nonunique drilling face is resolved explicitly and stays bound after a dimension edit", async t => {
  const { start, call } = await fixture(t);
  const face = { ref: "stock", kind: "faces", selector: { geomType: "plane", one: true } };
  const operations = [stock, feature("drill", "part.drill", { body: "@stock", face, diameter: 5 })];
  const target = { modelFile: start.modelFile, expectedRevision: 0, fromWorkbench: true, scene: true };
  let issue;
  await assert.rejects(call("execute", { ...target, operations, commit: false }), error => {
    issue = error.details?.issue;
    return issue?.code === "GEOMETRY_SELECTION_AMBIGUOUS";
  });
  assert.equal(issue.input.field, "face");
  assert.equal(issue.choices.length, 6);
  const side = issue.choices.find(c => c.center[0] === 40);
  const request = withRepairs({ method: "execute", args: { ...target, operations, commit: false } }, side.operations);
  const preview = await call(request.method, request.args);
  assert.ok(preview.preview);
  assert.equal((await start.project()).head, 0);
  const saved = await start.edit(request.args.operations, "from side");
  const next = await saved.edit([{ op: "set_dimension", id: "stock", field: "length", value: 90 }], "stretch");
  const [hole] = await holes(next);
  assert.equal(hole.through, true);
  assert.ok(Math.abs(hole.axialSpan - 90) < 1e-5);
});

test("a panel can retry a failed blind depth with its draft, preserve the repair and expose blocked dependents", async t => {
  const { start, call } = await fixture(t);
  const a = await start.edit([set("width", 18), stock, feature("rib", "part.box", { length: 42, width: bind("width"), height: 20 }),
    feature("bore", "part.drill", { body: "@rib", face: { ref: "rib", kind: "faces", selector: { position: "front" } },
      diameter: 6, depth: 12 }), move("@bore")], "side hole");
  const title = { zh: "宽度", en: "Width" };
  const { parameterPanel } = await a.publishPanel({ title, fields: [{ key: "w", type: "number", label: title, value: 18 }],
    featureOperations: [set("width", bind("w"))] });
  const args = { modelFile: a.modelFile, expectedRevision: a.revision, panelId: parameterPanel.id, values: { w: 9 } };
  let issue;
  await assert.rejects(call("preview_panel", args), error => {
    issue = error.details.issue;
    return issue?.code === "INVALID_HOLE";
  });
  assert.equal(issue.thickness, 9);
  assert.equal(issue.dimensions[0].field, "depth");
  assert.deepEqual(issue.causes, ["parameter:width"]);
  const repair = [{ op: "set_dimension", id: "bore", field: "depth", value: 6 }];
  const request = withRepairs({ method: "preview_panel", args }, repair);
  await call(request.method, request.args);
  assert.equal((await a.project()).head, 1);
  await assert.rejects(call("preview_panel", args), { code: "INVALID_HOLE" });
  assert.equal((await a.project()).head, 1);
  const b = await a.applyPanel(parameterPanel.id, args.values, "reduce width and depth", repair);
  await assert.rejects(call("apply_panel", request.args), { status: 409 });
  const c = await b.applyPanel(parameterPanel.id, { w: 14 }, "adjust width");
  assert.equal((await holes(c))[0].axialSpan, 6);
  const d = await c.edit([{ ...repair[0], value: 7 }], "local depth");
  assert.equal((await d.project()).parameterPanel.id, parameterPanel.id);
  const e = await d.applyPanel(parameterPanel.id, { w: 13 }, "panel after local edit");
  assert.equal((await holes(e))[0].axialSpan, 7);
  const preview = await e.diagnose([{ op: "suppress", id: "rib", suppressed: true }]);
  assert.deepEqual(preview.review.blocked.map(f => f.id), ["bore", "move"]);
});
