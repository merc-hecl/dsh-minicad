import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as cad from "@classcad/smlibwasm";
import { fixture } from "./feature-fixture.mjs";
import { adjustmentRequest, featureFields } from "../src/shared/parameter-panel.js";
import { commandContext, designContext } from "../src/shared/design.js";

const feature = (id, command, inputs) => ({ op: "upsert", id, name: id, command, inputs });
const dimension = (id, field, value) => ({ op: "set_dimension", id, field, value });
const set = (id, value) => ({ op: "set_parameter", id, value });
const face = (ref, position) => ({ ref, kind: "faces", selector: { position } });
const close = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-5 + 1e-8 * Math.abs(expected), value + " ≠ " + expected);
const fields = trace => trace.dimensions.map(d => d.id + "." + d.field);
const box = feature("blank", "part.box", { length: 48, width: 30, height: 16 });
const rounded = feature("blend", "part.fillet", {
  body: "@blank", edges: { ref: "blank", kind: "edges", selector: { parallelTo: [0, 0, 1] } }, radius: 5,
});
const bent = feature("path", "curve.filletPolyline", {
  points: [[0, 0, 0], [0, 0, 28], [32, 0, 28], [32, 0, 0]], radius: 8,
});
const pathLength = r => 88 - 4 * r + Math.PI * r;

async function readback(w, expected) {
  const step = await w.export("step");
  const part = cad.fromStep(await readFile(step.path));
  try {
    assert.ok(part.isValid());
    close(part.volume, expected);
    close((await w.project()).design.metrics.volume, expected);
  } finally { part.dispose(); }
}

test("shell and transition edits keep independent inputs, diagnose failures and retain the saved version", async t => {
  const { start, open, invoke } = await fixture(t);
  const shell = feature("wall", "part.shell", { body: "@blend", thickness: { parameter: "gauge" }, openings: face("blend", "top") });
  const saved = await start.edit([set("gauge", 2), box, rounded, shell], "hollow");
  const inner = (await saved.geometry("faces")).items.find(f => Math.abs(f.radius - 3) < 1e-6);
  const trace = await saved.trace(inner.id);
  assert.deepEqual(fields(trace), ["wall.thickness", "blend.radius"]);
  assert.deepEqual(trace.independent, ["gauge"]);
  const params = featureFields(trace, "feature");
  const draft = Object.fromEntries(params.map(p => [p.id, p.key === "thickness" ? 3 : 7]));
  const { args } = adjustmentRequest(await saved.project(), params, draft, "zh", false, true);
  const trial = await invoke("cad_execute", { operations: args.operations, commit: false, summary: "preview",
    modelFile: saved.modelFile, expectedRevision: 1 });
  const updated = (await saved.geometry("faces", {}, trial.runId)).items;
  assert.ok(updated.some(f => Math.abs(f.radius - 4) < 1e-6));
  assert.equal((await saved.project()).head, 1);
  const revised = await saved.commit(trial.runId, "change wall and round");
  const area = (a, b, r) => a * b - (4 - Math.PI) * r ** 2;
  await readback(revised, area(48, 30, 7) * 16 - area(42, 24, 4) * 13);
  await assert.rejects(saved.edit([set("gauge", 1)], "stale"), { status: 409 });
  const reopened = open(2);
  const bad = await reopened.diagnose([dimension("blend", "radius", 40)]);
  assert.equal(bad.issue.input.field, "radius");
  assert.deepEqual(bad.issue.affected.map(f => f.id), ["wall"]);
  assert.equal(bad.issue.dimensions[0].value, 40);
  const reset = await reopened.edit([dimension("wall", "thickness", null), set("gauge", 2.5)], "rebind");
  const failure = await reset.diagnose([set("gauge", 20)]);
  assert.equal(failure.issue.input.field, "thickness");
  assert.equal(failure.issue.input.parameter, "gauge");
  assert.deepEqual(failure.issue.causes, ["parameter:gauge"]);
  await assert.rejects(reset.edit([set("gauge", 20)], "too thick"));
  assert.equal((await reset.project()).head, 3);
  await readback(reset, area(48, 30, 7) * 16 - area(43, 25, 4.5) * 13.5);
});

test("outward shells and local walls distinguish wall and opening faces", async t => {
  const { start, invoke } = await fixture(t);
  const inputs = { body: "@blank", openings: face("blank", "top"), thickness: 2, sharpCorners: true, outward: true };
  const outside = await start.edit([box, feature("wall", "part.shell", inputs)], "outside");
  await readback(outside, 52 * 34 * 18 - 48 * 30 * 16);
  const { design } = await outside.project();
  const object = designContext(design).active;
  const spec = await invoke("cad_command_schema", { command: "part.shellWalls" });
  const view = designContext(design, { selection: [{ object, kind: "faces", index: 0 }] });
  const { inputs: preset } = commandContext(spec, view, design.featureModel.features, null);
  assert.equal(preset.openings[0].index, 0);
  assert.equal(preset.walls, undefined);
  const wall = walls => feature("wall", "part.shellWalls", { ...inputs, outward: false, walls, wallThickness: 4 });
  const issue = (await outside.diagnose([wall(inputs.openings)])).issue;
  assert.equal(issue.input.field, "walls");
  assert.deepEqual(issue.related, ["openings"]);
  const closed = await outside.edit([wall(face("blank", "bottom"))], "local thickness");
  const changed = await closed.edit([dimension("wall", "wallThickness", 5)], "base thickness");
  await readback(changed, 48 * 30 * 16 - 44 * 26 * 11);
});

test("sketch and curve geometry allow direct edits, restore inheritance and reject excessive corner radii", async t => {
  const { start, open } = await fixture(t);
  const drawing = await start.edit([feature("outline", "sketch.roundedRectangle", { width: 40, height: 19, radius: 4 })], "profile");
  const edge = (await drawing.geometry("edges")).items.find(e => e.type === "circle");
  assert.deepEqual(fields(await drawing.trace(edge.id)), ["outline.width", "outline.height", "outline.radius"]);
  const shape = await drawing.edit([feature("solid", "part.extrude", { profile: "@outline", height: 12 })], "extrude");
  const face = (await shape.geometry("faces")).items.find(f => f.type === "cylinder");
  const trace = await shape.trace(face.id);
  assert.ok(fields(trace).includes("outline.radius"));
  assert.ok(fields(trace).includes("solid.height"));
  const resized = await shape.edit([dimension("outline", "width", 31), dimension("outline", "radius", 6)], "edit profile");
  await readback(resized, (31 * 19 - (4 - Math.PI) * 36) * 12);
  const failure = await resized.diagnose([dimension("outline", "height", 9)]);
  assert.equal(failure.issue.input.field, "radius");
  assert.equal(failure.issue.issues[0].max, 4.5);
  const restored = await open(3).edit([dimension("outline", "radius", null), { op: "rebuild" }], "reset");
  await readback(restored, (31 * 19 - (4 - Math.PI) * 16) * 12);
});

test("open surfaces retain their path and thickness dimensions through previews, rebuilds and a STEP round trip", async t => {
  const { start, open } = await fixture(t);
  const sheet = feature("sheet", "surface.extrudedCurve", { path: "@path", height: 10, direction: [0, 1, 0] });
  const surface = await start.edit([bent, sheet], "bend");
  const side = (await surface.geometry("faces")).items.find(f => f.type !== "plane");
  const trace = await surface.trace(side.id);
  assert.deepEqual(fields(trace), ["sheet.height", "path.radius"]);
  const params = featureFields(trace, "feature");
  const draft = Object.fromEntries(params.map(p => [p.id, p.key === "radius" ? 6 : 14]));
  const { args } = adjustmentRequest(await surface.project(), params, draft, "en", false, true);
  assert.match(args.summary, /sheet · Height/);
  assert.match(args.summary, /path · Bend radius/);
  const preview = await surface.trial(args.operations);
  close(preview.metrics.sizeY, 14);
  const batch = await surface.evaluate([{ operations: [dimension("sheet", "height", 17)] }]);
  close(batch.items[0].metrics.sizeY, 17);
  const formed = await surface.edit([feature("strap", "surface.thickenBoth", { sheet: "@sheet", thickness: 2 })], "center wall");
  const corner = (await formed.geometry("faces")).items.find(f => f.type !== "plane");
  assert.deepEqual(fields(await formed.trace(corner.id)), ["strap.thickness", "path.radius", "sheet.height"]);
  const edits = [dimension("strap", "thickness", 4), dimension("sheet", "height", 12), dimension("path", "radius", 11)];
  const trial = await formed.trial(edits);
  close(trial.metrics.volume, 4 * 12 * pathLength(11));
  await formed.commit(trial.runId, "resize bend");
  const next = await open(3).edit([dimension("path", "radius", 9), { op: "rebuild" }], "continue");
  await readback(next, 4 * 12 * pathLength(9));
  const broken = await next.diagnose([dimension("path", "radius", 34)]);
  assert.equal(broken.issue.featureId, "path");
  assert.equal(broken.issue.input.field, "radius");
  assert.deepEqual(broken.issue.affected.map(f => f.id), ["sheet", "strap"]);
});

test("sweeps expose separate radii across SMP conversion and support gradual section scaling", async t => {
  const { start } = await fixture(t);
  const section = feature("rod", "sketch.circle", { radius: 2 });
  const handle = await start.edit([bent, section, feature("handle", "part.sweep", { profile: "@rod", path: "@path" })], "sweep");
  const cylinders = (await handle.geometry("faces")).items.filter(f => f.type === "cylinder");
  assert.equal(cylinders.length, 3);
  for (const f of cylinders) assert.deepEqual(fields(await handle.trace(f.id)), ["path.radius", "rod.radius"]);
  const modified = await handle.edit([dimension("rod", "radius", 3), dimension("path", "radius", 9)], "modify sweep");
  await readback(modified, Math.PI * 9 * pathLength(9));
  const inputs = { profile: "@rod", path: "@axis", endScale: 1.5 };
  const tapered = await modified.edit([feature("axis", "curve.line", { start: [0, 0, 0], end: [0, 0, 30] }),
    feature("neck", "part.sweep", inputs)], "variable section");
  const tip = (await tapered.geometry("faces")).items.find(f => f.type !== "plane");
  const scale = (await tapered.trace(tip.id)).dimensions.find(d => d.field === "endScale");
  assert.equal(scale.unit, undefined);
  const wide = await tapered.edit([dimension("neck", "endScale", 2)], "scale");
  await readback(wide, Math.PI * 10 * (9 + 18 + 36));
  const bad = await wide.diagnose([dimension("neck", "endScale", 0)]);
  assert.equal(bad.issue.input.field, "endScale");
  const loop = feature("axis", "curve.polyline", { points: [[0, 0], [30, 0], [30, 30], [0, 30]], closed: true });
  const mismatch = await wide.diagnose([loop]);
  assert.equal(mismatch.issue.input.field, "endScale");
  assert.deepEqual(mismatch.issue.related, ["path"]);
});

test("lofts expose placed profiles, diagnose a repeated section and preserve tangent control", async t => {
  const { start } = await fixture(t);
  const inputs = { sections: ["@lower", "@upper"], startTangent: [0, 0, 1], endTangent: [0, 0, 1] };
  const base = await start.edit([feature("lower", "sketch.circle", { radius: 10 }), feature("tip", "sketch.circle", { radius: 5 }),
    feature("upper", "part.translate", { body: "@tip", by: [0, 0, 22] }), feature("loft", "part.loft", inputs)], "transition");
  const side = (await base.geometry("faces")).items.find(f => f.type !== "plane");
  assert.deepEqual(fields(await base.trace(side.id)), ["lower.radius", "tip.radius"]);
  const fail = await base.diagnose([feature("loft", "part.loft", { ...inputs, sections: ["@lower", "@lower"] })]);
  assert.equal(fail.issue.input.field, "sections");
  assert.deepEqual(fail.issue.input.path, [1]);
  const conflict = await base.diagnose([feature("loft", "part.loft", { ...inputs, ruled: true })]);
  assert.equal(conflict.issue.input.field, "startTangent");
  const initial = (await base.project()).design.metrics.volume;
  const larger = await base.edit([dimension("tip", "radius", 7)], "revise loft");
  assert.ok((await larger.project()).design.metrics.volume > initial);
  const ruled = await larger.edit([feature("loft", "part.loft", { sections: inputs.sections, ruled: true })], "straight");
  await readback(ruled, Math.PI * 22 * (100 + 70 + 49) / 3);
});

test("ribs add a connected web to a solid, reject detached material and keep the baseline editable", async t => {
  const { start, open } = await fixture(t);
  const line = z => feature("line", "curve.line", { start: [-16, 0, z], end: [16, 0, z] });
  const rib = feature("rib", "part.rib", { body: "@blank", path: "@line", height: 12, direction: [0, 0, 1], thickness: 2 });
  const web = await start.edit([box, line(8), rib], "rib");
  const side = (await web.geometry("faces")).items.find(f => f.center[2] > 10);
  assert.deepEqual(fields(await web.trace(side.id)), ["rib.height", "rib.thickness"]);
  await readback(web, 48 * 30 * 16 + 32 * 12 * 2);
  const failure = await web.diagnose([line(12)]);
  assert.equal(failure.issue.input.ref, "line");
  await assert.rejects(web.edit([line(12)], "detached"));
  const closed = feature("line", "curve.polyline", { points: [[0, 0, 8], [10, 0, 8], [5, 8, 8]], closed: true });
  assert.equal((await web.diagnose([closed])).issue.input.field, "path");
  const revised = await open(1).edit([dimension("rib", "thickness", 3), dimension("rib", "height", 10)], "resize rib");
  await readback(revised, 48 * 30 * 16 + 32 * 10 * 3);
});

test("constrained paths drive a surface and remain editable alongside the extrusion height", async t => {
  const { start } = await fixture(t);
  const drawing = {
    points: [{ id: "a", x: 0, y: 0, fixed: true }, { id: "b", x: 12, y: 0 }],
    curves: [{ id: "line", kind: "line", start: "a", end: "b" }],
    constraints: [{ id: "level", kind: "horizontal", refs: ["line"] }, { id: "span", kind: "x", refs: ["b"], value: 12 }],
  };
  const path = await start.edit([feature("baseline", "curve.constrained", { drawing })], "baseline");
  const edge = (await path.geometry("edges")).items[0];
  assert.deepEqual(fields(await path.trace(edge.id)), ["baseline.span"]);
  const sheet = await path.edit([feature("sheet", "surface.extrudedCurve", { path: "@baseline", height: 9, direction: [0, 0, 1] })], "sheet");
  const side = (await sheet.geometry("faces")).items[0];
  assert.deepEqual(fields(await sheet.trace(side.id)), ["sheet.height", "baseline.span"]);
  const resized = await sheet.edit([dimension("baseline", "span", 17), dimension("sheet", "height", 6)], "resize");
  close((await resized.geometry("faces")).items[0].area, 17 * 6);
});

test("surface loft and sweep use ordered open curves and validate orientation inputs", async t => {
  const { start } = await fixture(t);
  const line = (id, z, r) => feature(id, "curve.line", { start: [-r, 0, z], end: [r, 0, z] });
  const sections = ["@first", "@last"];
  const ruled = await start.edit([line("first", 0, 6), line("last", 21, 12),
    feature("loft", "surface.loftedCurves", { sections, ruled: true })], "ruled");
  close((await ruled.geometry("faces")).items[0].area, 21 * 18);
  const fail = await ruled.diagnose([feature("loft", "surface.loftedCurves", { sections, closed: true })]);
  assert.equal(fail.issue.issues[0].minItems, 3);
  const axis = feature("axis", "curve.line", { start: [0, 0, 0], end: [0, 0, 21] });
  const sweep = { profile: "@first", path: "@axis", up: [0, 1, 0], endScale: 2, twist: 0 };
  const sheet = await ruled.edit([axis, feature("sweep", "surface.sweptCurve", sweep)], "sweep");
  const side = (await sheet.geometry("faces")).items[0];
  close(side.area, 21 * 18);
  const trace = await sheet.trace(side.id);
  assert.equal(trace.dimensions.find(d => d.field === "twist").unit, "deg");
  const bad = await sheet.diagnose([feature("sweep", "surface.sweptCurve", { ...sweep, translational: true })]);
  assert.equal(bad.issue.input.field, "up");
  const twisted = await sheet.edit([dimension("sweep", "twist", 45)], "twist");
  assert.ok((await twisted.geometry("faces")).items[0].area > side.area);
});
