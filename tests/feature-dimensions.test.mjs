import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as cad from "@classcad/smlibwasm";
import { createWorkspace } from "dsh-minicad/workspace";
import { createCadTools } from "dsh-minicad/tools";
import { Store } from "../src/kernel/store.js";
import { effectiveInputs, sketchEdits } from "../src/shared/feature-dimensions.js";
import { adjustmentRequest, featureFields } from "../src/shared/parameter-panel.js";

const feature = (id, command, inputs) => ({ op: "upsert", id, name: id, command, inputs });
const set = (id, value) => ({ op: "set_parameter", id, value });
const bind = parameter => ({ parameter });
const dimension = (id, field, value, instance) => ({ op: "set_dimension", id, field, value, ...(instance && { instance }) });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, a + " vs " + b);
const holes = async (workspace, runId) => (await workspace.geometry("holes", {}, runId)).items;
const sorted = items => items.map(h => Number(h.hole.diameter.toFixed(6))).sort((a, b) => a - b);
const grid = { body: "@stock", xCount: 2, yCount: 2, xSpacing: bind("pitch"), ySpacing: 34, diameter: bind("common") };

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "minicad-dimensions-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const project = await new Store(dir).dispatch("create", { sessionId: "editor" });
  const call = (name, args) => new Store(dir).dispatch(name, { projectId: project.id, ...args });
  const open = expectedRevision => createWorkspace(call, { modelFile: project.modelFile, expectedRevision });
  const tools = new Map(createCadTools(call, async () => project).map(tool => [tool.name, tool]));
  const invoke = (name, args) => tools.get(name).execute(args, { agent: { id: "next" } });
  return { start: open(0), open, invoke, call };
}

async function plate(workspace, length, corner, extra) {
  const all = await holes(workspace);
  assert.equal(all.length, extra ? 5 : 4);
  for (const { hole } of all) {
    const [x, y] = hole.center;
    assert.equal(hole.through, true);
    if (extra && Math.hypot(x, y) < 1e-6) { near(hole.diameter, 10); continue; }
    near(Math.abs(x), length / 2 - 8);
    near(Math.abs(y), 17);
    near(hole.diameter, x > 0 && y > 0 ? corner : 5);
  }
  const volume = length * 50 * 6 - Math.PI * 6 / 4 * (75 + corner ** 2 + (extra ? 100 : 0));
  const output = await workspace.export("step");
  const solid = cad.fromStep(await readFile(output.path, "utf8"));
  try {
    assert.ok(solid.isValid());
    assert.equal(solid.solids().length, 1);
    near(solid.volume, volume);
    assert.equal(solid.faces().filter(f => f.geomType === "cylinder").length, all.length);
  } finally { solid.dispose(); }
}

test("a hole pattern keeps local dimensions across five edits, STEP, reopen and inheritance changes", async t => {
  const { start, open, invoke } = await fixture(t);
  const a = await start.edit([set("length", 80), set("margin", 8), set("pitch", { expression: "length - 2 * margin" }),
    set("common", 5), feature("stock", "part.box", { length: bind("length"), width: 50, height: 6 }),
    feature("mounts", "part.drillGrid", grid)], "A");
  await plate(a, 80, 5, false);
  const b = await a.edit([set("length", 100)], "B");
  await plate(b, 100, 5, false);
  const corner = (await holes(b)).find(({ hole: { center: [x, y] } }) => x > 0 && y > 0);
  const target = { modelFile: b.modelFile, expectedRevision: b.revision };
  const trace = await invoke("cad_trace", { ...target, reference: corner.id });
  assert.equal(trace.status, "resolved");
  assert.deepEqual(trace.instance.position, [42, 17, 3]);
  assert.equal(trace.dimensions[0].parameter, "common");
  const local = value => dimension("mounts", "diameter", value, trace.instance.uid);
  const preview = await invoke("cad_execute", { ...target, operations: [local(6)], commit: false, summary: "local" });
  assert.deepEqual(sorted(await holes(b, preview.runId)), [5, 5, 5, 6]);
  assert.equal((await b.project()).head, 2);
  const c = await b.commit(preview.runId, "C");
  await plate(c, 100, 6, false);
  await assert.rejects(b.edit([local(7)], "stale"), { status: 409 });
  const d = await c.edit([set("length", 110)], "D");
  await plate(d, 110, 6, false);
  const e = await d.edit([feature("center", "part.drill", { body: "@mounts", diameter: 10 })], "E");
  await plate(e, 110, 6, true);
  const fresh = await open(e.revision).edit([{ op: "rebuild" }, set("common", 5.5)], "shared");
  assert.deepEqual(sorted(await holes(fresh)), [5.5, 5.5, 5.5, 6, 10]);
  const edge = (await fresh.geometry("edges")).items.find(e => e.type === "circle" && e.radius === 3);
  const after = await fresh.trace(edge.id);
  assert.equal(after.instance.uid, trace.instance.uid);
  assert.equal(after.dimensions[0].overridden, true);
  assert.equal(after.dimensions[0].group.value, 5.5);
  assert.ok(!after.independent.includes("common"));
  const inherited = await fresh.edit([local(null)], "reset");
  assert.deepEqual(sorted(await holes(inherited)), [5.5, 5.5, 5.5, 5.5, 10]);
  assert.deepEqual(sorted(await holes(await inherited.undo())), [5.5, 5.5, 5.5, 6, 10]);
});

test("polar tools support independent, group and source bindings without changing another pattern", async t => {
  const { start } = await fixture(t);
  const a = await start.edit([set("d", 5), set("r", { expression: "d / 2" }), set("special", 4),
    feature("flange", "part.cylinder", { radius: 48, height: 8 }),
    feature("bit", "part.hole", { radius: bind("r"), depth: 15 }),
    feature("placed", "part.translate", { body: "@bit", by: [0, 0, 5] }),
    feature("outer", "part.polar", { body: "@placed", count: 6, radius: 36 }),
    feature("inner", "part.polar", { body: "@bit", count: 3, radius: 18 }),
    feature("holes", "part.cut", { body: "@flange", tool: ["@inner", "@outer"] })], "flange");
  const ref = (await holes(a)).find(h => h.hole.center[0] > 35).id;
  const trace = await a.trace(ref);
  const { instance } = trace;
  const field = featureFields(trace, "instance").find(f => f.key === "radius");
  assert.equal(field.value, 5);
  const request = adjustmentRequest(await a.project(), [field], { [field.id]: 7 }, "zh", false, false);
  assert.deepEqual(request.args.operations, [dimension("outer", "radius", 3.5, instance.uid)]);
  const special = value => dimension("outer", "radius", value, instance.uid);
  const batch = [special(bind("special")), dimension("outer", "radius", 3), set("d", 4)];
  const trial = await a.trial(batch);
  near(trial.review.patterns.find(p => p.featureId === "outer").clearance, 36 - 7);
  const b = await a.commit(trial.runId, "group");
  assert.deepEqual(sorted(await holes(b)), [4, 4, 4, 6, 6, 6, 6, 6, 8]);
  assert.ok((await holes(b)).find(h => h.hole.diameter === 8).hole.through);
  const c = await b.edit([set("special", 3.5)], "local formula");
  assert.deepEqual(sorted(await holes(c)), [4, 4, 4, 6, 6, 6, 6, 6, 7]);
  const d = await c.edit([special(null)], "group inheritance");
  assert.deepEqual(sorted(await holes(d)), [4, 4, 4, 6, 6, 6, 6, 6, 6]);
  const e = await d.edit([dimension("outer", "radius", null)], "source inheritance");
  assert.deepEqual(sorted(await holes(e)), Array(9).fill(4));
});

test("workbench edits use the traced location through preview, reordering, group changes and reset", async t => {
  const { start, open, call } = await fixture(t);
  const sites = points => feature("sites", "part.drillLocations", { body: "@block", points, diameter: bind("dia") });
  const points = [[-18, 0], [0, 0], [18, 0]];
  const a = await start.edit([set("dia", 4), feature("block", "part.box", { length: 60, width: 24, height: 6 }),
    sites(points)], "locations");
  async function adjust(workspace, scope, diameter, commit) {
    const selected = (await holes(workspace)).find(h => h.hole.center[0] > 10);
    const fields = featureFields(await workspace.trace(selected.id), scope);
    const draft = Object.fromEntries(fields.map(f => [f.id, f.key === "diameter" ? diameter : f.value]));
    const { method, args } = adjustmentRequest(await workspace.project(), fields, draft, "zh", commit, false);
    assert.equal(args.operations.length, 1);
    const result = await call(method, args);
    return commit ? open(result.head) : result.runId;
  }
  const preview = await adjust(a, "instance", 7, false);
  assert.deepEqual(sorted(await holes(a, preview)), [4, 4, 7]);
  assert.deepEqual(sorted(await holes(a)), [4, 4, 4]);
  const b = await adjust(a, "instance", 7, true);
  const c = await b.edit([sites(points.toReversed()), set("dia", 5)], "reorder");
  const d = await adjust(c, "feature", 6, true);
  assert.deepEqual(sorted(await holes(d)), [6, 6, 7]);
  near((await holes(d)).find(h => h.hole.diameter > 6.5).hole.center[0], 18);
  const e = await adjust(d, "instance", null, true);
  assert.deepEqual(sorted(await holes(e)), [6, 6, 6]);
  const restored = await adjust(e, "feature", null, true);
  assert.deepEqual(sorted(await holes(restored)), [5, 5, 5]);
});

test("reordering positions preserves a non-hole instance and removing its target is atomic", async t => {
  const { start } = await fixture(t);
  const sites = points => feature("tabs", "part.locations", { points, body: "@tab" });
  const points = [[-16, 0, 0], [16, 0, 0], [0, 14, 0]];
  const a = await start.edit([feature("tab", "part.box", { length: 8, width: 6, height: 4 }), sites(points)], "tabs");
  const uid = (await a.document()).featureModel.features[1].outputs[0].uid;
  const height = value => dimension("tabs", "height", value, uid);
  const b = await a.edit([height(10), sites(points.toReversed())], "move");
  const parts = (await b.project()).design.parts;
  assert.equal(parts.find(p => p.id === uid).size[2], 10);
  assert.equal(parts.find(p => p.id === uid).center[0], -16);
  await assert.rejects(b.edit([sites(points.slice(1))], "removed"), { code: "INSTANCE_MISSING" });
  await assert.rejects(b.edit([dimension("tabs", "height", 7, "other")], "missing"), { code: "INSTANCE_MISSING" });
  await assert.rejects(b.edit([height(0)], "bad value"), { code: "INVALID_FEATURE_DIMENSION" });
  assert.equal((await b.project()).head, b.revision);
  const c = await b.edit([height(null), sites(points.slice(1))], "reset and remove");
  assert.equal((await c.project()).design.parts.length, 2);
});

test("planar references, datums, counterbores, countersinks and blind depth follow the drilling direction", async t => {
  const { start } = await fixture(t);
  const a = await start.edit([
    feature("foot", "part.box", { length: 60, width: 24, height: 8 }),
    feature("rib", "part.box", { length: 8, width: 24, height: 32 }),
    feature("end", "part.translate", { body: "@rib", by: [-26, 0, 16] }),
    feature("bracket", "part.fuse", { body: "@foot", tool: "@end" }),
    feature("side", "part.drill", { body: "@bracket", face: { ref: "bracket", kind: "faces", selector: { position: "left" } },
      diameter: 5, depth: 6, boreDiameter: 9, boreDepth: 2 }),
    feature("datum", "datum.plane", { origin: [12, 0, 4], normal: [0, 0, 1], xDir: [1, 0, 0] }),
    feature("top", "part.drill", { body: "@side", plane: "@datum", diameter: 4, sinkDiameter: 8, angle: 90 })], "bracket");
  const all = await holes(a);
  assert.deepEqual(sorted(all), [4, 5, 9]);
  const side = all.find(h => h.hole.diameter === 5);
  near(Math.abs(side.axis.direction[0]), 1);
  assert.equal(side.hole.through, false);
  const top = all.find(h => h.hole.diameter === 4);
  assert.ok(top.hole.through);
  near(top.hole.center[0], 12);
  const trace = await a.trace(top.id);
  assert.ok(trace.features.some(f => f.role === "datum" && f.id === "datum"));
  assert.equal(trace.features.find(f => f.id === "top").references.plane, "@datum");
  for (const change of [dimension("side", "depth", 10), dimension("side", "boreDiameter", 4),
    dimension("top", "angle", 10), dimension("top", "sinkDiameter", 30)])
    await assert.rejects(a.edit([change], "invalid recess"), { code: "INVALID_HOLE" });
  await assert.rejects(a.edit([feature("outside", "part.drill", { body: "@top", diameter: 4, x: 100 })], "outside"), { code: "INVALID_HOLE" });
  assert.equal((await a.project()).head, 1);
});

test("a section plane inside the body locates blind holes from the entry surface", async t => {
  const { start } = await fixture(t);
  const block = feature("block", "part.box", { length: 60, width: 40, height: 10 });
  for (const [plane, axis, distance] of [["XY", 2, 5], ["XZ", 1, 20], ["YZ", 0, 30]]) {
    const trial = await start.trial([block, feature("hole", "part.drill", { body: "@block", plane, diameter: 4, depth: 3 })]);
    const [item] = await holes(start, trial.runId);
    near(Math.abs(item.hole.center[axis]), distance - 1.5);
    near(item.hole.axialSpan, 3);
    assert.equal(item.hole.through, false);
  }
});

test("translated and rotated hexagonal holes trace to the original layout and retain their local sizes", async t => {
  const { start } = await fixture(t);
  const a = await start.edit([
    feature("raw", "part.box", { length: 80, width: 50, height: 6 }),
    feature("array", "part.drillHex", { body: "@raw", spacing: 18, xCount: 2, yCount: 2, diameter: 5 }),
    feature("step", "part.translate", { body: "@array", by: [12, 8, 14] }),
    feature("rot", "part.rotate", { body: "@step", axis: "Z", angle: 30 }),
  ], "transform");
  const trace = await a.trace((await holes(a))[0].id);
  assert.deepEqual(trace.features.map(f => f.id), ["array", "step", "rot"]);
  assert.deepEqual(trace.placement.origin, [0, 0, 3]);
  near(trace.placement.direction[2], -1);
  assert.equal(trace.instance.count, 4);
  const b = await a.edit([dimension("array", "diameter", 6, trace.instance.uid)], "local");
  const all = await holes(b);
  assert.deepEqual(sorted(all), [5, 5, 5, 6]);
  const updated = await b.trace(all.find(h => h.hole.diameter > 5.5).id);
  assert.equal(updated.instance.uid, trace.instance.uid);
  assert.equal(updated.dimensions[0].group.inherited, 3);
  assert.equal(updated.dimensions[0].group.exceptions, 1);
  const exterior = (await b.geometry("faces")).items.find(f => f.type === "plane");
  assert.equal((await b.trace(exterior.id)).features[0].id, "raw");
});

test("an extruded profile traces each hole wall and edge to its circle, not adjacent dimensions", async t => {
  const { start } = await fixture(t);
  const drawing = {
    points: [0, -15, 15].map((x, i) => ({ id: "p" + i, x, y: 0, fixed: true })),
    curves: [35, 3, 4].map((radius, i) => ({ kind: "circle", id: "c" + i, center: "p" + i, radius })),
    constraints: ["outer", "left", "right"].map((id, i) =>
      ({ id: "d" + i, kind: "diameter", refs: ["c" + i], value: bind(id) })),
  };
  const a = await start.edit([set("outer", 70), set("left", 6), set("right", 8),
    feature("profile", "sketch.constrained", { drawing }),
    feature("pad", "part.extrude", { profile: "@profile", height: 7 })], "plate");
  for (const item of [...await holes(a), ...(await a.geometry("edges")).items.filter(e => e.radius < 10)]) {
    const left = item.radius < 3.5;
    const trace = await a.trace(item.id);
    assert.deepEqual(trace.independent, [left ? "left" : "right"]);
    assert.equal(trace.sketch.curve.id, left ? "c1" : "c2");
    assert.deepEqual(trace.dimensions.map(d => d.field), [left ? "d1" : "d2"]);
  }
  const b = await a.edit([dimension("profile", "d1", 7), set("left", 5)], "override");
  assert.deepEqual(sorted(await holes(b)), [7, 8]);
  const c = await b.edit([dimension("profile", "d1", null)], "restore");
  assert.deepEqual(sorted(await holes(c)), [5, 8]);
  const placed = await c.edit([
    feature("datum", "datum.plane", { origin: [4, 2, 3], normal: [0, 1, 0], xDir: [1, 0, 0] }),
    feature("placed", "sketch.onPlane", { profile: "@profile", plane: "@datum" }),
    feature("side", "part.extrude", { profile: "@placed", height: 6 }),
  ], "on datum");
  const trace = await placed.trace((await holes(placed)).find(h => h.hole.diameter < 6).id);
  assert.equal(trace.sketch.curve.id, "c1");
  assert.deepEqual(trace.independent, ["left"]);
  assert.ok(trace.features.some(f => f.role === "datum" && f.id === "datum"));
});

test("the driving member of an equal group can leave and rejoin without losing the original constraints", async t => {
  const { start } = await fixture(t);
  const drawing = {
    points: [[0, 0], [-12, 0], [12, 0], [0, 12]].map(([x, y], i) => ({ id: "p" + i, x, y, fixed: true })),
    curves: [25, 2, 2, 2].map((radius, i) => ({ kind: "circle", id: "c" + i, center: "p" + i, radius })),
    constraints: [
      { id: "size", kind: "diameter", refs: ["c1"], value: bind("dia") },
      { id: "ab", kind: "equal", refs: ["c1", "c2"] },
      { id: "bc", kind: "equal", refs: ["c2", "c3"] },
    ],
  };
  const profile = drawing => feature("s", "sketch.constrained", { drawing });
  const a = await start.edit([set("dia", 4), profile(drawing), feature("p", "part.extrude", { profile: "@s", height: 10 })], "equal");
  const selected = (await holes(a)).find(h => h.hole.center[0] < -10);
  const { sketch, dimensions } = await a.trace(selected.id);
  assert.equal(sketch.group.curves.length, 3);
  assert.equal(dimensions[0].instance, "c1");
  const local = value => dimension("s", "size", value, "c1");
  const b = await a.edit([local(7), set("dia", 5)], "independent");
  assert.deepEqual(sorted(await holes(b)), [5, 5, 7]);
  const f = (await b.document()).featureModel.features[0];
  const edits = structuredClone(effectiveInputs(f).drawing);
  edits.constraints.find(c => c.kind === "diameter" && c.refs[0] === "c1").value = 8;
  const plan = sketchEdits(f, edits);
  const c = await b.edit([...plan.operations, profile(plan.drawing)], "edit local");
  assert.deepEqual(sorted(await holes(c)), [5, 5, 8]);
  const d = await c.edit([local(null), set("dia", 6)], "reset");
  assert.deepEqual(sorted(await holes(d)), [6, 6, 6]);
  assert.deepEqual((await d.document()).featureModel.features[0].inputs.drawing.constraints, drawing.constraints);
});
