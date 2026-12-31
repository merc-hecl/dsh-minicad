import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as cad from "@classcad/smlibwasm";
import { createWorkspace } from "dsh-minicad/workspace";
import { createCadTools } from "dsh-minicad/tools";
import { Store } from "../src/kernel/store.js";
import { createWorker } from "../src/host/worker.js";
import { solvedDrawing } from "../src/shared/sketch.js";

const point = (id, x, y, fixed = false) => ({ id, x, y, fixed });
const line = (id, start, end) => ({ id, kind: "line", start, end });
const rule = (id, kind, ...refs) => ({ id, kind, refs });
const dim = (id, kind, value, ...refs) => ({ ...rule(id, kind, ...refs), value });
const parameter = value => ({ op: "set_parameter", id: "length", value, unit: "mm" });
const feature = (id, command, inputs) => ({ op: "upsert", id, command, name: id, inputs });
const profile = drawing => feature("profile", "sketch.constrained", { drawing });
const extrude = height => feature("pad", "part.extrude", { profile: "@profile", height });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} vs ${b}`);
const segment = () => ({ points: [point("origin", 0, 0, true), point("tip", 15, 3)],
  curves: [line("edge", "origin", "tip")], constraints: [rule("level", "horizontal", "edge")] });

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), "minicad-sketch-"));
  t.after(() => rm(dataDir, { recursive: true, force: true, maxRetries: 3 }));
  const project = await new Store(dataDir).dispatch("create", { sessionId: "user" });
  const call = (name, args) => new Store(dataDir).dispatch(name, { projectId: project.id, ...args });
  const start = createWorkspace(call, { modelFile: project.modelFile, expectedRevision: 0 });
  return { start, project, dataDir, call };
}

function perforated() {
  const drawing = {
    points: [point("A", 0, 0, true), point("B", 80, 0), point("C", 80, 50), point("D", 0, 50)],
    curves: [line("a", "A", "B"), line("b", "B", "C"), line("c", "C", "D"), line("d", "D", "A")],
    constraints: [rule("bottom", "horizontal", "a"), rule("right", "vertical", "b"),
      rule("top", "horizontal", "c"), rule("left", "vertical", "d"),
      dim("width", "dx", { parameter: "length" }, "A", "B"), dim("height", "dy", 50, "B", "C")],
  };
  for (const [corner, dx, dy] of [["A", 8, 8], ["B", -8, 8], ["C", -8, -8], ["D", 8, -8]]) {
    const p = drawing.points.find(item => item.id === corner);
    const center = "center" + corner, id = "hole" + corner;
    drawing.points.push(point(center, p.x + dx, p.y + dy));
    drawing.curves.push({ id, kind: "circle", center, radius: 2.5 });
    drawing.constraints.push(dim("u" + corner, "dx", dx, corner, center), dim("v" + corner, "dy", dy, corner, center),
      corner === "A" ? dim("size", "diameter", 5, id) : rule("size" + corner, "equal", "holeA", id));
  }
  return drawing;
}

test("constrained profiles keep offsets, hole diameters and a bound dimension across edits, replay and STEP", async t => {
  const { start } = await fixture(t);
  const drawing = perforated();
  const first = await start.edit([parameter(80), profile(drawing), extrude(6)], "plate");
  const doc = await first.document();
  const sketch = doc.featureModel.features[0];
  assert.equal(sketch.solution.dof, 0);
  assert.deepEqual(sketch.dependencies.parameters, ["length"]);
  assert.deepEqual(sketch.inputs.drawing, drawing);
  const trial = await first.trial([parameter(100)]);
  near(trial.metrics.volume, (5000 - Math.PI * 25) * 6);
  near((await first.project()).design.metrics.sizeX, 80);
  const saved = await first.commit(trial.runId, "longer");
  await assert.rejects(first.solveSketch(drawing), { status: 409 });
  const changed = await saved.edit([{ op: "rebuild" }], "recompute");
  assert.equal((await changed.document()).featureModel.features[0].solution.status, "fully_constrained");
  const { items } = await changed.geometry("holes");
  assert.equal(items.length, 4);
  for (const { hole } of items) {
    near(hole.diameter, 5);
    near(Math.abs(hole.center[0] - 50), 42);
    near(Math.abs(hole.center[1] - 25), 17);
  }
  const output = await changed.export("step");
  const body = cad.fromStep(await readFile(output.path, "utf8"));
  try { near(body.volume, trial.metrics.volume); } finally { body.dispose(); }
  const undo = await (await changed.undo()).undo();
  near((await undo.project()).design.metrics.sizeX, 80);
  near((await (await undo.redo()).project()).design.metrics.sizeX, 100);
});

test("dragging preserves free motion, reports contradictory dimensions and keeps the saved wire recoverable", async t => {
  const { start, call, project } = await fixture(t);
  const drawing = segment();
  const solution = await start.solveSketch(drawing, { point: "tip", x: 20, y: 6 });
  assert.equal(solution.status, "underconstrained");
  assert.equal(solution.dof, 1);
  near(solution.points[1].x, 20);
  near(solution.points[1].y, 0);
  assert.equal((await start.project()).head, 0);
  const wire = drawing => feature("path", "curve.constrained", { drawing });
  const changed = solvedDrawing(drawing, solution);
  changed.constraints.push(dim("length", "distance", 20, "edge"));
  const first = await start.edit([wire(changed)], "path");
  assert.equal((await first.solveSketch(changed)).dof, 0);
  const repeated = await first.solveSketch({ ...changed, constraints: [...changed.constraints, dim("copy", "distance", 20, "edge")] });
  assert.equal(repeated.dof, 0);
  assert.deepEqual(repeated.redundant, ["copy"]);
  near(repeated.points[1].x, 20);
  const bad = { ...changed, constraints: [...changed.constraints, dim("extra", "distance", 40, "edge")] };
  const conflict = await first.solveSketch(bad);
  assert.equal(conflict.status, "conflict");
  assert.deepEqual(conflict.conflicts.sort(), ["extra", "length"]);
  await assert.rejects(first.edit([wire(bad)], "invalid"), e =>
    e.code === "SKETCH_CONFLICT" && e.details.sketch.conflicts.includes("extra"));
  assert.equal((await first.project()).head, 1);
  const fixed = await first.edit([wire({ ...bad, constraints: bad.constraints.filter(c => c.id !== "length") })], "repair");
  near((await fixed.project()).design.metrics.sizeX, 40);
  const tools = createCadTools(call, async () => project);
  const inspect = tools.find(item => item.name === "cad_solve_sketch");
  const result = await inspect.execute({ modelFile: fixed.modelFile, expectedRevision: 2, drawing: changed }, { agent: { id: "next" } });
  assert.equal(result.status, "fully_constrained");
  assert.equal((await fixed.project()).head, 2);
});

test("a tangent arc retains a closed analytic profile under a radius edit and ignores construction lines", async t => {
  const { start } = await fixture(t);
  const drawing = {
    points: [point("o", 20, 0), point("s", 20, -5), point("e", 20, 5), point("a", 0, 5), point("b", 0, -5)],
    curves: [{ kind: "arc", id: "bow", center: "o", start: "s", end: "e" },
      line("top", "e", "a"), line("left", "a", "b"), line("bottom", "b", "s"),
      { ...line("radius", "o", "e"), construction: true }],
    constraints: [rule("t1", "tangent", "top", "bow"), rule("t2", "tangent", "bow", "bottom")],
  };
  const first = await start.edit([profile(drawing), extrude(4)], "tangent");
  near((await first.project()).design.metrics.volume, (200 + Math.PI * 25 / 2) * 4);
  assert.equal((await first.solveSketch(drawing)).dof, 7);
  const reversed = structuredClone(drawing);
  Object.assign(reversed.curves[0], { start: "e", end: "s", clockwise: true });
  near((await first.trial([profile(reversed)])).metrics.volume, (200 + Math.PI * 25 / 2) * 4);
  drawing.constraints.push(dim("r", "radius", 8, "bow"));
  const next = await first.edit([profile(drawing)], "R8");
  const solution = (await next.document()).featureModel.features[0].solution;
  assert.equal(solution.dof, 6);
  const [o, s, e, a, b] = solution.points;
  for (const [p, q] of [[s, b], [e, a]]) {
    near(Math.hypot(p.x - o.x, p.y - o.y), 8);
    near((p.x - o.x) * (p.x - q.x) + (p.y - o.y) * (p.y - q.y), 0);
  }
  assert.equal((await next.export("step")).report.readback.solids, 1);
});

test("a free circle solves before a drag, after release and after cancellation without saving a preview", async t => {
  const { start: workspace } = await fixture(t);
  const drawing = {
    points: [point("center", 2, 7)],
    curves: [{ id: "rim", kind: "circle", center: "center", radius: 7.5 }],
    constraints: [],
  };
  const initial = await workspace.solveSketch(drawing, null);
  assert.equal(initial.status, "underconstrained");
  assert.equal(initial.dof, 3);
  const moved = await workspace.solveSketch(drawing, { point: "center", x: 12, y: 0 });
  const released = solvedDrawing(drawing, moved);
  const settled = await workspace.solveSketch(released, null);
  near(settled.points[0].x, 12);
  near(settled.points[0].y, 0);
  near(settled.curves[0].radius, 7.5);
  await workspace.solveSketch(released, { point: "center", x: 24, y: 5 });
  assert.deepEqual(await workspace.solveSketch(released, null), settled);
  await assert.rejects(workspace.solveSketch(released, { point: "center", x: 1 }), /drag/);
  assert.equal((await workspace.project()).head, 0);
  const saved = await workspace.edit([profile(released), extrude(6)], "cylinder");
  near((await saved.project()).design.metrics.volume, Math.PI * 7.5 ** 2 * 6);
});

test("the isolated preview worker solves symmetric geometry and rejects invalid references without changing the design", async t => {
  const { dataDir, project, start } = await fixture(t);
  const worker = createWorker({ dataDir });
  const target = { projectId: project.id, modelFile: project.modelFile, expectedRevision: 0, fromWorkbench: true };
  const drawing = {
    points: [point("a", 0, -5, true), point("b", 0, 5, true), point("p", -7, 2, true), point("q", 5, 1)],
    curves: [{ ...line("axis", "a", "b"), construction: true }],
    constraints: [rule("mirror", "symmetric", "p", "q", "axis")],
  };
  try {
    const solve = input => worker.call("solve_sketch", { ...target, drawing: input });
    const solved = await solve(drawing);
    assert.equal(solved.dof, 0);
    near(solved.points[3].x, 7);
    near(solved.points[3].y, 2);
    await assert.rejects(solve({ ...drawing, constraints: [rule("bad", "parallel", "p", "axis")] }), { code: "INVALID_SKETCH" });
    await assert.rejects(solve({ ...drawing, curves: [line("broken", "a", "missing")] }), { code: "INVALID_SKETCH" });
    await assert.rejects(solve({ ...drawing, points: [...drawing.points, drawing.points[0]] }), { code: "INVALID_SKETCH" });
    assert.equal((await solve(drawing)).dof, 0);
    assert.equal((await start.project()).head, 0);
  } finally { await worker.dispose(); }
});

test("open and disconnected profiles fail without committing, joined segments remain editable as a path", async t => {
  const { start } = await fixture(t);
  const drawing = segment();
  drawing.points.push(point("joint", 16, 1), point("end", 14, 6), point("marker", 4, 1));
  drawing.curves.push(line("upright", "joint", "end"));
  drawing.constraints.push(rule("normal", "perpendicular", "upright", "edge"), dim("u", "x", 12, "end"),
    dim("v", "y", 7, "end"), rule("on", "onLine", "edge", "marker"), dim("at", "x", 6, "marker"));
  const wire = () => feature("path", "curve.constrained", { drawing });
  await assert.rejects(start.edit([wire()], "disconnected"), /single continuous path/);
  drawing.constraints.push(rule("join", "coincident", "tip", "joint"));
  await assert.rejects(start.edit([profile(drawing)], "open"), /Open profile/);
  assert.equal((await start.project()).head, 0);
  const first = await start.edit([wire()], "path");
  const { solution } = (await first.document()).featureModel.features[0];
  assert.equal(solution.dof, 0);
  for (const i of [1, 2]) {
    near(solution.points[i].x, 12);
    near(solution.points[i].y, 0);
  }
  near(solution.points[4].x, 6);
  near(solution.points[4].y, 0);
  near((await first.project()).design.metrics.sizeY, 7);
});

test("derived dimensions propagate to an annular profile, with radius edits and no line segments", async t => {
  const { start } = await fixture(t);
  const drawing = {
    points: [point("o", 5, -2, true)],
    curves: ["outer", "inner"].map((id, i) => ({ id, kind: "circle", center: "o", radius: i ? 4 : 8 })),
    constraints: [dim("outside", "diameter", { parameter: "length" }, "outer"),
      dim("inside", "radius", { parameter: "bore" }, "inner")],
  };
  const formula = { op: "set_parameter", id: "bore", value: { expression: "length / 2 - 4" } };
  const first = await start.edit([parameter(16), formula, profile(drawing), extrude(3)], "ring");
  const next = await first.edit([parameter(24)], "resize");
  const solved = await next.solveSketch(drawing);
  assert.equal(solved.dof, 0);
  near(solved.curves[1].radius, 8);
  near((await next.project()).design.metrics.volume, (144 - 64) * Math.PI * 3);
  await assert.rejects(next.edit([parameter(6)], "invalid radius"), { code: "INVALID_SKETCH" });
  assert.equal((await next.project()).head, 2);
});

test("a single constrained circle can drive a closed wire and change diameter", async t => {
  const { start } = await fixture(t);
  const drawing = {
    points: [point("center", 8, -4, true)],
    curves: [{ id: "rim", kind: "circle", center: "center", radius: 4 }],
    constraints: [dim("diameter", "diameter", { parameter: "length" }, "rim")],
  };
  const first = await start.edit([parameter(8), feature("ring", "curve.constrained", { drawing })], "rim");
  near((await first.project()).design.metrics.sizeX, 8);
  const next = await first.edit([parameter(14)], "larger");
  near((await next.project()).design.metrics.sizeX, 14);
  near((await next.project()).design.metrics.sizeY, 14);
});
