import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorker } from "../src/host/worker.js";
import { decodePreview } from "../src/shared/preview.js";
import { Store } from "../src/kernel/store.js";

const feature = (id, command, inputs) => ({ op: "upsert", id, name: id, command, inputs });
const box = feature("box", "part.box", { length: 40, width: 20, height: 5 });

async function workspace(t) {
  const directory = await mkdtemp(join(tmpdir(), "minicad-scene-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const project = await new Store(directory).dispatch("create");
  return (method, expectedRevision, args) => new Store(directory).dispatch(method, {
    projectId: project.id, modelFile: "model.smp", expectedRevision, ...args,
  });
}

test("datum references, components and visible topology survive reopening and selection", async t => {
  const call = await workspace(t);
  const operations = [
    { op: "component", id: "mount", name: "Mount" },
    feature("origin", "datum.point", { origin: [0, 0, 3] }),
    feature("axis", "datum.axis", { origin: "@origin", direction: [0, 1, 0] }),
    feature("plane", "datum.plane", { origin: "@origin", normal: [0, 0, 1] }),
    feature("frame", "datum.frame", { origin: "@origin", normal: [0, 0, 1], xDir: [1, 0, 0] }),
    feature("circle", "sketch.circle", { radius: 4 }),
    feature("profile", "sketch.onPlane", { profile: "@circle", plane: "@plane" }),
    feature("boss", "part.extrude", { profile: "@profile", height: 10 }),
    { ...box, component: "mount" },
  ];
  const project = await call("execute", 0, { operations });
  const active = project.context.active;
  const visibility = Object.fromEntries(project.context.objects.map(o => [o.id, true]));
  await call("set_context", 1, { patch: { visibility, component: "mount" } });
  const scene = await call("scene", 1);
  assert.ok(scene.preview);
  assert.equal(scene.ranges.length, 8);
  assert.equal(scene.ranges.at(-1).edgeCount, 12);
  assert.ok(scene.ranges.at(-1).snap.some(s => s.type === "mid"));
  assert.equal(scene.ranges.at(-2).center[2], 8);
  await call("set_context", 1, { patch: { isolate: active, selection: [{ object: active, kind: "edges", index: 0 }] } });
  const context = await call("context", 1, { command: "part.fillet", featureId: "plane" });
  assert.deepEqual(context.downstream, ["profile", "boss"]);
  assert.equal(context.component, "mount");
  assert.deepEqual(context.shown, [active]);
  assert.equal(context.commands[0].inputs.body, "@box");
  assert.equal(context.commands[0].inputs.edges[0].index, 0);
  assert.equal((await call("scene", 1)).ranges[0].edgeStart, 0);
  assert.equal((await call("context", 1, { command: "files.meshBoolean" })).commands[0].available, false);
  const trial = await call("validate_commands", 1, { operations: [feature("round", "part.fillet", { ...context.commands[0].inputs, radius: 1 })] });
  assert.deepEqual(trial.featureChanges.rebuiltFeatureIds, ["round"]);
  assert.equal((await call("get", 1)).head, 1);
  await assert.rejects(call("validate_commands", 1, { operations: [feature("bad", "part.box", { ...box.inputs, width: -1 })] }),
    e => e.details.featureId === "bad" && e.details.issues[0].key === "width");
  await assert.rejects(call("set_context", 0, { patch: { selection: [] } }));
});

test("rollback, insertion, reference repair, undo to empty and branch redo", async t => {
  const call = await workspace(t);
  const edit = (revision, ...operations) => call("execute", revision, { operations });
  const first = await edit(0, box, feature("round", "part.fillet", { body: "@box", edges: [{ ref: "box", kind: "edges", index: 0 }], radius: 1 }));
  assert.equal((await call("undo", 1)).head, 0);
  assert.equal((await call("redo", 0)).head, 1);
  const rollback = await edit(1, { op: "roll", id: "box" });
  assert.equal(rollback.design.featureModel.features[1].deferred, true);
  const inserted = await edit(2, feature("other", "part.box", { ...box.inputs, length: 60 }));
  assert.deepEqual(inserted.design.featureModel.features.map(f => f.id), ["box", "other", "round"]);
  const resumed = await edit(3, { op: "roll" }, { op: "repair", id: "round", field: "edges", value: [{ ref: "box", kind: "edges", index: 2 }] });
  assert.equal(resumed.design.featureModel.output, "round");
  assert.equal(resumed.context.active, first.context.active);
  assert.notDeepEqual(resumed.design.featureModel.features[2].bindings, first.design.featureModel.features[1].bindings);
  assert.equal((await call("undo", 4)).canRedo, true);
  const branch = await edit(3, { op: "rename", id: "other", name: "Branch" });
  assert.equal(branch.head, 5);
  assert.equal(branch.canRedo, false);
  assert.equal((await call("restore", 5, { revision: 4 })).design.featureModel.output, "round");
});

test("worker shares component membership, mixed mesh topology and transient previews without advancing history", async t => {
  const dataDir = await mkdtemp(join(tmpdir(), "minicad-context-"));
  const worker = createWorker({ dataDir });
  t.after(async () => { await worker.dispose(); await rm(dataDir, { recursive: true, force: true }); });
  const project = await worker.call("create");
  const target = { projectId: project.id, modelFile: project.modelFile };
  const call = (method, expectedRevision, args) => worker.call(method, { ...target, expectedRevision, ...args });
  const first = await call("execute", 0, { operations: [box, { op: "component", id: "c", name: "C" },
    feature("mesh", "files.tessellate", { body: "@box" })] });
  await call("set_context", 1, { patch: { component: "c" } });
  const move = x => feature("move", "part.translate", { body: "@box", by: [x, 0, 0] });
  const prior = await call("process_state", 1);
  for (const x of [60, 100]) {
    const preview = await call("execute", 1, { operations: [move(x)], scene: true, fromWorkbench: true, commit: false });
    const data = decodePreview(Buffer.from(preview.preview, "base64"));
    assert.equal(Math.max(...data.faceIndices), 6);
    assert.ok(Math.max(...data.positions) >= x);
  }
  assert.equal(prior.id, (await call("process_state", 1)).id);
  assert.equal((await call("get", 1)).context.active, first.context.active);
  const second = await call("execute", 1, { operations: [move(60)] });
  assert.equal(second.design.featureModel.features.at(-1).component, "c");
  const scene = await call("scene", 2);
  assert.equal(scene.ranges[1].faceStart, 1);
  assert.equal(scene.ranges[1].edgeStart, 0);
  assert.equal(scene.ranges[1].center[0], 60);
  await assert.rejects(call("set_context", 2, { patch: { selection: [{ object: second.context.active, kind: "faces", index: 6 }] } }));
  assert.equal((await call("undo", 2)).design.geometryType, "mesh");
  assert.equal((await call("redo", 1)).workingTreeChanged, false);
});

test("shared proposal rebuilds unlocked dimensions, persists edits and applies once", async t => {
  const call = await workspace(t);
  const set = (id, value) => ({ op: "set_parameter", id, value });
  await call("execute", 0, { operations: [set("w", 10), set("h", 4), set("l", { expression: "2*w" }),
    feature("plate", "part.box", { length: { parameter: "l" }, width: { parameter: "w" }, height: { parameter: "h" } })] });
  await call("set_context", 1, { patch: { lock: { id: "h", locked: true } } });
  await assert.rejects(call("execute", 1, { operations: [set("h", 7)] }), /Locked parameter/);
  const options = [{ label: "Wide", values: { w: 12, h: 6 } }, { label: "Duplicate", values: { w: 12 } }];
  const { proposal } = await call("propose", 1, { title: "Width", options });
  assert.equal(proposal.options.length, 1);
  assert.ok(Math.abs(proposal.options[0].metrics.volume - 1152) < 1e-5);
  assert.equal((await call("get", 1)).head, 1);
  const review = { id: proposal.id, version: 1 };
  await call("set_context", 1, { patch: { review: { ...review, values: { w: 14 } } } });
  await assert.rejects(call("execute", 1, { operations: [set("w", 12)], review }));
  const context = await call("context", 1);
  assert.deepEqual(context.proposal.draft, { w: 14 });
  const result = await call("execute", 1, { operations: [set("w", 14)], fromWorkbench: true, review: { ...review, version: 2 } });
  assert.equal(result.head, 2);
  assert.equal(result.design.featureModel.values.l, 28);
  assert.equal(result.context.proposal, null);
  assert.deepEqual(result.context.locks, { h: 4 });
  const next = await call("propose", 2, { title: "Narrow", options });
  await call("set_context", 2, { patch: { review: { id: next.proposal.id, version: 1, dismiss: true } } });
  assert.equal((await call("get", 2)).head, 2);
  assert.equal((await call("context", 2)).proposal, null);
});

test("command bindings and declared limits constrain edits and derived dimensions without a panel", async t => {
  const call = await workspace(t);
  const set = (id, value) => ({ op: "set_parameter", id, value });
  const bind = parameter => ({ parameter });
  const constraints = { exclusiveMin: 0, max: 25 };
  const result = await call("execute", 0, { operations: [
    { ...set("a", 8), constraints }, set("b", 6), set("c", -4), set("x", 0),
    set("r", { expression: "a + x" }),
    feature("profile", "sketch.regularPolygon", { radius: bind("r"), sides: bind("b") }),
    feature("solid", "part.extrude", { profile: "@profile", height: bind("c") }),
    feature("moved", "part.translate", { body: "@solid", by: [bind("x"), 0, bind("a")] }),
  ] });
  const fields = new Map(result.dimensionFields.map(field => [field.id, field]));
  assert.deepEqual(fields.get("a"), { id: "a", ...constraints });
  assert.equal(fields.get("r").exclusiveMin, 0);
  assert.equal(fields.get("b").integer, true);
  assert.equal(fields.get("b").min, 3);
  assert.equal(fields.get("c").nonzero, true);
  const saved = await call("execute", 1, { operations: [set("a", 25), set("x", -2)] });
  assert.equal(saved.design.featureModel.values.r, 23);
  assert.deepEqual(saved.design.featureModel.parameters.find(p => p.id === "a").constraints, constraints);
  for (const [id, value] of [["a", 0], ["a", 26], ["a", { expression: "x" }], ["b", 2], ["b", 3.5], ["c", 0], ["x", -25]]) {
    await assert.rejects(call("execute", 2, { operations: [set(id, value)], fromWorkbench: true, commit: false }),
      e => ["INVALID_PARAMETER_VALUE", "INVALID_COMMAND_INPUT"].includes(e.code));
  }
  await assert.rejects(call("execute", 2, { operations: [set("a", -1)] }), /positive number/);
  const { proposal } = await call("propose", 2, { title: "Move", options: [{ label: "Left", values: { x: -3 } }] });
  await assert.rejects(call("set_context", 2, { patch: { review: {
    id: proposal.id, version: proposal.version, values: { x: -26 },
  } } }), e => e.details.parameter === "r");
  const current = await call("get", 2);
  assert.equal(current.head, 2);
  assert.equal(current.workingTreeChanged, false);
  assert.deepEqual(current.context.proposal.draft, { x: -3 });
});

test("panel dimensions keep their sign and integer constraints across revisions and proposal edits", async t => {
  const call = await workspace(t);
  const set = (id, value) => ({ op: "set_parameter", id, value });
  const bind = parameter => ({ parameter });
  const label = { zh: "高度", en: "Height" };
  await call("execute", 0, { operations: [
    set("height", 10), set("count", 4), set("offset", 0), box,
    feature("position", "part.translate", { body: "@box", by: [bind("offset"), 0, bind("height")] }),
  ] });
  await call("publish_panel", 1, { panel: {
    title: label,
    fields: [
      { key: "z", type: "number", label, value: 10, min: 5, max: 15, step: 0.5 },
      { key: "n", type: "integer", label: { zh: "孔数", en: "Holes" }, value: 4, min: 1, max: 8 },
      { key: "x", type: "number", label: { zh: "偏移", en: "Offset" }, value: 0, min: -10 },
    ],
    featureOperations: [set("height", bind("z")), set("count", bind("n")), set("offset", bind("x"))],
    checks: [{ measurement: { kind: "count", entityKind: "solids" }, expected: 1 }],
  } });
  const changed = await call("execute", 1, { operations: [set("height", 20.5), set("count", 20), set("offset", -3)] });
  assert.equal(changed.head, 2);
  assert.deepEqual(changed.dimensionFields.map(f => [f.id, f.exclusiveMin === 0, f.integer]),
    [["height", true, false], ["count", true, true], ["offset", false, false]]);
  for (const value of [0, -1]) {
    await assert.rejects(call("execute", 2, { operations: [set("height", value)], fromWorkbench: true, commit: false }), /positive number/);
    await assert.rejects(call("propose", 2, { options: [{ label: "Invalid", values: { count: value } }] }), /positive integer/);
  }
  await assert.rejects(call("execute", 2, { operations: [set("height", { expression: "offset * 2" })] }), /positive number/);
  const { proposal } = await call("propose", 2, { title: "Height", options: [{ label: "Raise", values: { height: 22 } }] });
  await assert.rejects(call("set_context", 2, { patch: { review: {
    id: proposal.id, version: proposal.version, values: { count: 2.5 },
  } } }), /positive integer/);
  const current = await call("get", 2);
  assert.equal(current.head, 2);
  assert.equal(current.workingTreeChanged, false);
  assert.deepEqual(current.context.proposal.draft, { height: 22 });
});

test("transform hides the consumed original in preview and after saving an explicitly shown body", async t => {
  const call = await workspace(t);
  const { context } = await call("execute", 0, { operations: [box] });
  await call("set_context", 1, { patch: { focused: context.active, visibility: { [context.active]: true } } });
  assert.equal((await call("context", 1)).focused, context.active);
  const operations = [feature("moved", "part.translate", { body: "@box", by: [25, 0, 0] })];
  const trial = await call("execute", 1, { operations, fromWorkbench: true, commit: false, scene: true });
  assert.deepEqual(trial.ranges.map(r => r.ref), ["moved"]);
  await call("execute", 1, { operations });
  const scene = await call("scene", 2);
  assert.deepEqual(scene.ranges.map(r => r.ref), ["moved"]);
  assert.deepEqual(scene.ranges[0].center, trial.ranges[0].center);
});
