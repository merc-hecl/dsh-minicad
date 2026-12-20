import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorker } from "../src/host/worker.js";
import { decodePreview } from "../src/shared/preview.js";
import { adjustmentFields, adjustmentRequest } from "../src/shared/parameter-panel.js";
import { inputBounds, sliderBounds, stepValue } from "../src/client/dimension-input.js";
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

test("workbench previews and agent edits share dimension expressions across revisions", async t => {
  const call = await workspace(t);
  const set = (id, value) => ({ op: "set_parameter", id, value });
  await call("execute", 0, { operations: [set("w", 10), set("h", 4), set("l", { expression: "2*w" }),
    feature("plate", "part.box", { length: { parameter: "l" }, width: { parameter: "w" }, height: { parameter: "h" } })] });
  const operations = [set("w", 12)];
  const preview = await call("execute", 1, { operations, fromWorkbench: true, commit: false });
  assert.equal(preview.values.l, 24);
  assert.ok(Math.abs(preview.metrics.volume - 1152) < 1e-5);
  const original = await call("get", 1);
  assert.equal(original.head, 1);
  assert.equal(original.design.featureModel.values.w, 10);
  const result = await call("execute", 1, { operations });
  assert.equal(result.head, 2);
  assert.equal(result.design.featureModel.values.l, 24);
  assert.ok(Math.abs(result.design.metrics.volume - preview.metrics.volume) < 1e-5);
  const edited = await call("execute", 2, { operations: [set("h", 7)], fromWorkbench: true });
  assert.equal(edited.head, 3);
  assert.ok(Math.abs(edited.design.metrics.volume - 2016) < 1e-5);
  const restored = await call("undo", 3);
  assert.equal(restored.head, 2);
  assert.equal(restored.design.featureModel.values.h, 4);
});

test("command bindings constrain edits and derived dimensions without a panel", async t => {
  const call = await workspace(t);
  const set = (id, value) => ({ op: "set_parameter", id, value });
  const bind = parameter => ({ parameter });
  const result = await call("execute", 0, { operations: [
    set("a", 8), set("b", 6), set("c", -4), set("x", 0),
    set("r", { expression: "a + x" }),
    feature("profile", "sketch.regularPolygon", { radius: bind("r"), sides: bind("b") }),
    feature("solid", "part.extrude", { profile: "@profile", height: bind("c") }),
    feature("moved", "part.translate", { body: "@solid", by: [bind("x"), 0, bind("a")] }),
  ] });
  const fields = new Map(result.dimensionFields.map(field => [field.id, field]));
  assert.equal(fields.has("a"), false);
  assert.equal(fields.get("r").exclusiveMin, 0);
  assert.equal(fields.get("b").integer, true);
  assert.equal(fields.get("b").min, 3);
  assert.equal(fields.get("c").nonzero, true);
  const saved = await call("execute", 1, { operations: [set("a", 25), set("x", -2)] });
  assert.equal(saved.design.featureModel.values.r, 23);
  await assert.rejects(call("execute", 2, { operations: [{ ...set("a", 26), constraints: { max: 30 } }] }));
  for (const [id, value] of [["a", 0], ["a", { expression: "x" }], ["b", 2], ["b", 3.5], ["c", 0], ["x", -25]]) {
    await assert.rejects(call("execute", 2, { operations: [set(id, value)], fromWorkbench: true, commit: false }),
      e => ["INVALID_PARAMETER_VALUE", "INVALID_COMMAND_INPUT"].includes(e.code));
  }
  await assert.rejects(call("execute", 2, { operations: [set("a", -1)] }), e => e.code === "INVALID_COMMAND_INPUT");
  await assert.rejects(call("validate_commands", 2, { operations: [set("x", -26)] }), e => e.details.featureId === "profile" && e.details.issues[0].key === "radius");
  const current = await call("get", 2);
  assert.equal(current.head, 2);
  assert.equal(current.workingTreeChanged, false);
  assert.equal(current.design.featureModel.values.x, -2);
});

test("native dimensions are independent of panel widget bounds across revisions and trial edits", async t => {
  const call = await workspace(t);
  const set = (id, value) => ({ op: "set_parameter", id, value });
  const bind = parameter => ({ parameter });
  const label = { zh: "半径", en: "Radius" };
  await call("execute", 0, { operations: [
    set("radius", 10), set("count", 4), set("offset", 0),
    feature("profile", "sketch.regularPolygon", { radius: bind("radius"), sides: bind("count") }),
    feature("solid", "part.extrude", { profile: "@profile", height: 5 }),
    feature("position", "part.translate", { body: "@solid", by: [bind("offset"), 0, 0] }),
  ] });
  await call("publish_panel", 1, { panel: {
    title: label,
    fields: [
      { key: "z", type: "number", label, value: 10, min: 5, max: 15, step: 0.5 },
      { key: "n", type: "integer", label: { zh: "边数", en: "Sides" }, value: 4, min: 1, max: 8 },
      { key: "x", type: "number", label: { zh: "偏移", en: "Offset" }, value: 0, min: -10 },
    ],
    featureOperations: [set("radius", bind("z")), set("count", bind("n")), set("offset", bind("x"))],
    checks: [{ measurement: { kind: "count", entityKind: "solids" }, expected: 1 }],
  } });
  const changed = await call("execute", 1, { operations: [set("radius", 20.5), set("count", 20), set("offset", -3)] });
  assert.equal(changed.head, 2);
  assert.deepEqual(changed.dimensionFields, [{ id: "radius", exclusiveMin: 0 }, { id: "count", min: 3, integer: true }]);
  for (const value of [0, -1]) {
    await assert.rejects(call("execute", 2, { operations: [set("radius", value)], fromWorkbench: true, commit: false }), e => e.code === "INVALID_COMMAND_INPUT");
    await assert.rejects(call("validate_commands", 2, { operations: [set("count", value)] }), e => e.code === "INVALID_COMMAND_INPUT");
  }
  await assert.rejects(call("execute", 2, { operations: [set("radius", { expression: "offset * 2" })] }), e => e.code === "INVALID_COMMAND_INPUT");
  await assert.rejects(call("execute", 2, { operations: [set("radius", 22), set("count", 2.5)] }), e => e.code === "INVALID_COMMAND_INPUT");
  const current = await call("get", 2);
  assert.equal(current.head, 2);
  assert.equal(current.workingTreeChanged, false);
  assert.equal(current.design.featureModel.values.radius, 20.5);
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

test("dimension edits share bindings, scene previews, checks and revision guards with published panels", async t => {
  const call = await workspace(t);
  const set = (id, value) => ({ op: "set_parameter", id, value });
  const label = { zh: "边长", en: "Side" };
  const bind = parameter => ({ parameter });
  const first = await call("execute", 0, { operations: [
    { ...set("x", 12), unit: "mm", properties: { label } },
    set("y", 12), set("h", 5), set("double", { expression: "h * 2" }),
    feature("part", "part.box", { length: bind("x"), width: bind("y"), height: bind("double") }),
  ] });
  const fields = adjustmentFields(first);
  assert.deepEqual(fields.map(f => f.key), ["x", "y", "h"]);
  assert.deepEqual(fields[0].label, label);
  const send = (project, values, save) => {
    const fields = adjustmentFields(project);
    const draft = Object.fromEntries(fields.map(f => [f.id, values[f.key] ?? f.value]));
    const { method, args } = adjustmentRequest(project, fields, draft, "en", save, false);
    return call(method, project.head, { ...args, fromWorkbench: true });
  };
  assert.equal((await send(first, { h: 6 }, false)).values.double, 12);
  await call("publish_panel", 1, { panel: { title: label,
    fields: [{ key: "side", label, type: "number", value: 12, min: 5, max: 25, step: 0.5 }],
    featureOperations: [set("x", bind("side")), set("y", bind("side"))],
    checks: [{ measurement: { kind: "size", axis: "z" }, max: 15 }] } });
  const current = await call("get", 1);
  const [side, height] = adjustmentFields(current);
  assert.deepEqual(side.parameterIds, ["x", "y"]);
  assert.deepEqual(inputBounds(side), { min: 0, max: undefined });
  assert.deepEqual(sliderBounds(side), { min: 5, max: 25 });
  assert.equal(stepValue(25, side, 1), 25.5);
  assert.equal(side.unit, "mm");
  assert.equal(height.key, "h");
  const preview = await send(current, { side: 14, h: 6 }, false);
  assert.equal(preview.values.double, 12);
  assert.equal(preview.ranges.length, 1);
  assert.equal((await call("get", 1)).head, 1);
  await assert.rejects(send(current, { h: 10 }, true), error => !error.validation.passed);
  await assert.rejects(call("apply_panel", 1, { panelId: current.parameterPanel.id, values: { side: 12 }, nativeValues: { x: 13 } }));
  const changed = await send(current, { side: 14, h: 6 }, true);
  assert.equal(changed.head, 2);
  assert.deepEqual(changed.design.featureModel.values, { x: 14, y: 14, h: 6, double: 12 });
  await assert.rejects(send(current, { h: 4 }, true));
  const next = await send(changed, { side: 16 }, true);
  assert.deepEqual(next.design.featureModel.values, { x: 16, y: 16, h: 6, double: 12 });
  assert.equal(next.parameterPanel.id, current.parameterPanel.id);
  const final = await send(next, { side: 30 }, true);
  assert.deepEqual(final.design.featureModel.values, { x: 30, y: 30, h: 6, double: 12 });
  assert.deepEqual(sliderBounds(adjustmentFields(final)[0]), { min: 5, max: 25 });
});

test("a replacement assembly hides its pinned input by default and respects explicit visibility", async t => {
  const call = await workspace(t);
  await call("build", 0, { source: "function build(p,cad) { return cad.assembly([{ id:'base', name:'Base', shape:cad.Box(12,8,4) }]) }" });
  const replacement = await call("execute", 1, { operations: [
    box, feature("cover", "part.translate", { body: "@box", by: [0, 0, 10] }),
    feature("pair", "part.compound", { bodies: ["@box", "@cover"] }),
  ] });
  const input = replacement.context.objects.find(o => o.ref === "base");
  assert.deepEqual(replacement.context.shown, replacement.design.parts.map(p => p.id));
  await call("set_context", 2, { patch: { visibility: { [input.id]: true } } });
  assert.equal((await call("scene", 2)).ranges.length, 3);
  const next = await call("execute", 2, { operations: [{ op: "rebuild" }] });
  assert.ok(next.context.shown.includes(input.id));
});
