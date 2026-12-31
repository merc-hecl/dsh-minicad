import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as cad from "@classcad/smlibwasm";
import { fixture } from "./feature-fixture.mjs";

const feature = (id, command, inputs) => ({ op: "upsert", id, name: id, command, inputs });
const set = (id, value) => ({ op: "set_parameter", id, value });
const paint = (id, faces) => feature("paint", "select.colored", { body: "@" + id, faces, color: "blue" });
const close = (n, expected) => assert.ok(Math.abs(n - expected) < 1e-6, n + " ≠ " + expected);
const blue = async w => (await w.geometry("faces")).items.filter(f => f.color === "#0000FF");
const top = async w => (await w.geometry("faces")).items.findIndex(f => f.normal?.[2] > 0.99 && f.center[2] > 4.99);
const slot = [
  set("span", 119),
  feature("stock", "part.box", { length: 120, width: 60, height: 10 }),
  feature("tool", "part.box", { length: { parameter: "span" }, width: 16, height: 6 }),
  feature("shift", "part.translate", { body: "@tool", by: [0, 3, 4] }),
  feature("cut", "part.cut", { body: "@stock", tool: "@shift" }),
];

test("a saved region drives checks, colors and provenance across a split, saturation and reunion", async t => {
  const { start, open, invoke } = await fixture(t);
  const a = await start.edit(slot, "slot");
  const faces = { ref: "cut", kind: "faces", index: await top(a), scope: "region" };
  const measurement = { kind: "region_area", featureId: "contact" };
  const check = { measurement, min: 5279, max: 5297 };
  const b = await a.edit([feature("contact", "select.region", { body: "@cut", faces }), paint("cut", "@contact"),
    { op: "set_check", id: "support", check }], "contact region", [check]);
  const { topology } = (await b.document()).inspection.items[0];
  const batch = await b.evaluate([119, 120, 121].map(span => ({ parameters: { span } })), {
    measurements: [measurement], checks: [check],
  });
  for (const [i, row] of batch.items.entries()) {
    assert.equal(row.error, undefined);
    close(row.metrics.volume, i ? 64320 : 64384);
    close(row.measurements[0].value, i ? 5280 : 5296);
    assert.equal(row.validation.passed, true);
    assert.equal(row.inspection.items[0].count, i ? 2 : 1);
    assert.equal(row.inspection.items[0].topology, topology);
  }
  const trial = await b.trial([set("span", 120)], [check]);
  assert.equal(trial.review.topology[0].change, "split");
  assert.equal((await b.measure([measurement], trial.runId)).items[0].count, 2);
  assert.equal((await blue(b)).length, 1);
  await b.commit(trial.runId, "open ends", [check]);
  const c = open(3);
  const d = await c.edit([set("span", 121)], "beyond ends");
  const graph = await d.graph("topology:" + topology);
  assert.ok(graph.upstream.includes("feature:stock"));
  assert.ok(graph.downstream.includes("feature:paint"));
  const trace = graph.nodes.find(n => n.uid === topology).trace;
  assert.equal(trace.indices.length, 2);
  assert.deepEqual(trace.members.map(m => m.normal), [[0,0,1], [0,0,1]]);
  const colored = await blue(d);
  assert.equal(colored.length, 2);
  for (const f of colored) {
    const origin = await invoke("cad_trace", { modelFile: d.modelFile, expectedRevision: d.revision, reference: f.id });
    assert.equal(origin.features.find(f => f.role === "origin").id, "stock");
    assert.deepEqual(origin.regions.map(r => r.uid), [topology]);
  }
  const saved = cad.fromStep(await readFile((await d.export("step")).path, "utf8"));
  try {
    assert.ok(saved.isValid());
    close(saved.volume, 64320);
    const contact = saved.faces().filter(f => f.color?.[2] === 1);
    assert.equal(contact.length, 2);
    close(contact.reduce((s, f) => s + f.area, 0), 5280);
  } finally { saved.dispose(); }
  const reverse = await d.diagnose([set("span", 119)]);
  assert.equal(reverse.review.topology[0].change, "merged");
  const e = await d.edit([set("span", 119)], "close ends");
  assert.equal((await blue(e)).length, 1);
  const off = await e.edit([{ op: "suppress", id: "contact", suppressed: true }], "suspend");
  assert.equal((await off.document()).inspection.items[0].status, "unresolved");
  await assert.rejects(off.measure([measurement]), { code: "TOPOLOGY_MISSING" });
  assert.equal((await (await off.undo()).document()).inspection.items[0].status, "passed");
});

test("a single face needs an explicit choice after a split or merge without advancing the head", async t => {
  const { start, invoke } = await fixture(t);
  const a = await start.edit(slot, "slot");
  const b = await a.edit([paint("cut", [{ ref: "cut", kind: "faces", index: await top(a) }])], "one face");
  const change = [set("span", 120)];
  const target = { modelFile: b.modelFile, expectedRevision: b.revision };
  const { issue } = await invoke("cad_validate", { ...target, diagnose: true, operations: change });
  assert.equal(issue.topology.reason, "split");
  assert.deepEqual(issue.input.path, [0]);
  const pieces = issue.choices.filter(c => c.kind === "geometry");
  assert.deepEqual(pieces.map(c => Math.round(c.area)).sort(), [2280, 3000]);
  const region = issue.choices.find(c => c.kind === "region");
  const preview = await b.trial([...change, ...region.operations]);
  assert.equal((await b.geometry("faces", undefined, preview.runId)).items.filter(f => f.color).length, 2);
  await assert.rejects(b.edit(change, "unresolved"), { code: "REFERENCE_UNRESOLVED" });
  assert.equal((await b.project()).head, b.revision);
  const picked = pieces.find(c => c.center[1] > 0);
  const c = await b.edit([...change, ...picked.operations], "one side");
  await assert.rejects(b.commit(preview.runId, "stale"), { status: 409 });
  const d = await c.edit([set("span", 121)], "extend");
  assert.equal((await blue(d)).length, 1);
  assert.ok((await blue(d))[0].center[1] > 0);
  const merge = await d.diagnose([set("span", 119)]);
  assert.equal(merge.issue.topology.reason, "merged");
  assert.equal(merge.issue.choices.length, 1);
  assert.equal((await d.project()).head, d.revision);
});

test("items and filtered picks do not silently take the first face when a saved selection splits", async t => {
  const { start } = await fixture(t);
  const a = await start.edit(slot, "slot");
  const faces = { ref: "cut", kind: "faces", derivedFrom: { ref: "stock", kind: "faces", selector: { position: "top" } } };
  const b = await a.edit([feature("contact", "select.region", { body: "@cut", faces }),
    paint("cut", { ref: "contact", item: 0 })], "single member");
  const change = [set("span", 120)];
  const { issue } = await b.diagnose(change);
  assert.equal(issue.topology.reason, "split");
  assert.equal((await b.diagnose([...change, ...issue.choices[1].operations])).valid, true);
  const c = await b.edit([paint("cut", { ...faces, pick: 0 })], "filtered pick");
  assert.equal((await c.diagnose(change)).issue.topology.reason, "split");
  const d = await c.edit([paint("cut", "@contact"), ...change], "whole selection");
  assert.equal((await blue(d)).length, 2);
  assert.equal((await d.diagnose([{ op: "rebuild" }])).featureChanges.topology.length, 0);
});

test("a new parallel face cannot replace an entirely removed contact region", async t => {
  const { start } = await fixture(t);
  const a = await start.edit(slot, "slot");
  const b = await a.edit([paint("cut", { ref: "cut", kind: "faces", index: await top(a), scope: "region" })], "contact");
  const edits = [feature("tool", "part.box", { length: 130, width: 100, height: 6 })];
  const { issue } = await b.diagnose(edits);
  assert.equal(issue.topology.reason, "missing");
  assert.equal(issue.topology.scope, "region");
  const replacement = issue.choices.find(c => c.normal?.[2] > 0.99);
  close(replacement.center[2], 1);
  await assert.rejects(b.edit(edits, "remove top"), { code: "REFERENCE_UNRESOLVED" });
  close((await blue(b))[0].center[2], 5);
  const c = await b.edit([...edits, ...replacement.operations], "select new support");
  close((await blue(c))[0].center[2], 1);
});

test("split edges drive fillet length and a copied face region remains complete when rebound", async t => {
  const { start } = await fixture(t);
  const a = await start.edit(slot, "slot");
  const index = (await a.geometry("edges")).items.findIndex(e => e.center[0] > 59.9 && e.center[2] > 4.9);
  const b = await a.edit([feature("round", "part.fillet", { body: "@cut", radius: 0.1,
    edges: { ref: "cut", kind: "edges", index, scope: "region" } })], "fillet");
  const request = { kind: "region_length", featureId: "round", path: "edges" };
  close((await b.measure([request])).items[0].value, 60);
  const c = await b.edit([set("span", 120)], "split", [{ measurement: request, expected: 44 }]);
  assert.equal((await c.measure([request])).items[0].count, 2);
  const d = await c.edit([feature("raised", "part.translate", { body: "@cut", by: [4, 0, 12] })], "move");
  const pick = (await d.geometry("faces")).items.findIndex(f => f.center[2] > 16.99);
  const e = await d.edit([paint("raised", { ref: "raised", kind: "faces", index: pick, scope: "region" })], "select both");
  assert.equal((await blue(e)).length, 2);
  const g = await e.edit([set("span", 119)], "join");
  assert.equal((await blue(g)).length, 1);
});

test("a removed bore cannot redirect a persistent pick to an adjacent instance", async t => {
  const { start } = await fixture(t);
  const drill = points => feature("holes", "part.drillLocations", { body: "@blank", diameter: 4, points });
  const a = await start.edit([feature("blank", "part.cylinder", { radius: 32, height: 8 }),
    drill([[-3,0], [3,0]])], "bores");
  const index = (await a.geometry("faces")).items.findIndex(f => f.type === "cylinder" && f.center[0] < -2);
  const b = await a.edit([paint("holes", { ref: "holes", kind: "faces", index })], "bore wall");
  const c = await b.edit([drill([[3,0], [-3,0]])], "reorder");
  close((await blue(c))[0].center[0], -3);
  const edits = [drill([[3,0]])];
  const { issue } = await c.diagnose(edits);
  assert.equal(issue.topology.reason, "missing");
  assert.ok(issue.topology.sources[0].instance);
  const replacement = issue.choices.find(c => c.type === "cylinder" && c.center[0] > 2);
  assert.ok(replacement);
  const d = await c.edit([...edits, ...replacement.operations], "select remaining bore");
  close((await blue(d))[0].center[0], 3);
});

test("new intersection edges retain the identities of their adjacent faces", async t => {
  const { start } = await fixture(t);
  const drill = points => feature("holes", "part.drillLocations", { body: "@blank", diameter: 4, points });
  const a = await start.edit([feature("blank", "part.box", { length: 80, width: 50, height: 6 }),
    drill([[-3,0], [3,0]])], "bores");
  const index = (await a.geometry("edges")).items.findIndex(e => e.type === "circle" && e.center[0] < 0);
  const b = await a.edit([feature("rim", "part.chamfer", { body: "@holes", distance: 0.2,
    edges: { ref: "holes", kind: "edges", index } })], "chamfer one rim");
  const c = await b.edit([drill([[3,0], [-3,0]])], "reorder");
  close((await c.geometry("faces")).items.find(f => f.type === "cone").center[0], -3);
  const { issue } = await c.diagnose([drill([[3,0]])]);
  assert.equal(issue.topology.reason, "missing");
  assert.equal(issue.topology.kind, "edges");
  assert.ok(issue.topology.sources[0].adjacent.some(s => s.instance));
});

test("a merge with a different source requires approval and unrelated matches remain ambiguous", async t => {
  const { start } = await fixture(t);
  const a = await start.edit([feature("block", "part.box", { length: 80, width: 50, height: 10 }),
    set("height", 8), feature("small", "part.box", { length: 30, width: 50, height: { parameter: "height" } }),
    feature("placed", "part.translate", { body: "@small", by: [52,0,0] }),
    feature("join", "part.fuse", { body: "@block", tool: "@placed" })], "step");
  const invalid = await a.diagnose([paint("join", { ref: "join", kind: "faces", selector: { facing: [0,0,1] }, scope: "single" })]);
  assert.equal(invalid.issue.topology.reason, "ambiguous");
  const b = await a.edit([paint("join", { ref: "join", kind: "faces", index: await top(a), scope: "region" })], "contact");
  const edits = [set("height", 10)];
  const { issue } = await b.diagnose(edits);
  assert.equal(issue.topology.reason, "merged");
  assert.equal(issue.choices.length, 1);
  const c = await b.edit([...edits, ...issue.choices[0].operations], "accept full surface");
  close((await blue(c))[0].area, 5350);
  assert.equal((await c.diagnose([{ op: "rebuild" }])).valid, true);
});

test("a reused feature name cannot silently redirect a saved region check", async t => {
  const { start } = await fixture(t);
  const region = feature("surface", "select.region", { body: "@stock",
    faces: { ref: "stock", kind: "faces", selector: { position: "top" } } });
  const stock = feature("stock", "part.box", { length: 30, width: 20, height: 10 });
  const check = { op: "set_check", id: "area", check: { measurement: { kind: "region_area", featureId: "surface" }, expected: 600 } };
  const a = await start.edit([stock, region, check], "check");
  const before = (await a.document()).inspection.items[0];
  assert.equal(before.status, "passed");
  const b = await a.edit([{ op: "remove_feature", id: "surface" }, region], "replace");
  const after = (await b.document()).inspection.items[0];
  assert.equal(after.status, "unresolved");
  assert.equal(after.topology, before.topology);
  const c = await b.edit([check], "rebind");
  const rebound = (await c.document()).inspection.items[0];
  assert.equal(rebound.status, "passed");
  assert.notEqual(rebound.topology, before.topology);
});

test("indexed references to standalone curves work without solid history tags", async t => {
  const { start } = await fixture(t);
  const a = await start.edit([feature("arc", "curve.centerArc", { center: [0,0,0], radius: 4, startAngle: 0, angle: 80 })], "arc");
  const { results } = await a.query([{ command: "measure.radius", inputs: { edge: { ref: "arc", kind: "edges", index: 0 } } }]);
  close(results[0].value, 4);
});
