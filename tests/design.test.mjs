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
