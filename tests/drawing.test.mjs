import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { unzipSync } from "fflate";
import { fixture } from "./feature-fixture.mjs";

const feature = (id, command, inputs) => ({ op: "upsert", id, name: id, command, inputs });
const set = (id, value) => ({ op: "set_parameter", id, value });
const stock = feature("stock", "part.box", { length: 80, width: 42, height: 7 });
const bore = feature("bore", "part.drill", { body: "@stock", diameter: { parameter: "dia" }, x: { parameter: "x" }, y: -5 });
const extra = feature("extra", "part.drill", { body: "@bore", diameter: 4, x: 18, y: 11, depth: 2 });
const sheet = { op: "set_drawing", id: "D1", title: "孔位 <&> 01" };
const initial = [set("dia", 6), set("x", -10), stock, bore];

test("hole rows follow the driving feature and flag new and lost holes across trials, commits and history", async t => {
  const { start, invoke, open } = await fixture(t);
  const w = await start.edit([...initial, sheet], "sheet");
  const a = (await w.document()).drawings[0];
  assert.equal(a.ready, true);
  assert.equal(a.rows.length, 1);
  assert.ok((await w.graph("drawing:D1")).upstream.includes("feature:bore"));
  assert.deepEqual(a.rows.map(r => [r.number, r.x, r.y, r.diameter, r.through]), [[1, 30, 16, 6, true]]);
  const trial = await w.trial([set("dia", 8), set("x", -3)]);
  const preview = (await w.document(trial.runId)).drawings[0];
  assert.equal(preview.ready, true);
  assert.deepEqual(preview.rows.map(r => [r.number, r.x, r.diameter]), [[1, 37, 8]]);
  const newer = await w.commit(trial.runId, "resize");
  const exported = await invoke("cad_export", { modelFile: w.modelFile, revision: newer.revision, drawingId: sheet.id, format: "svg" });
  const svg = await readFile(exported.path, "utf8");
  assert.match(svg, /孔位 &lt;|孔位 &#60;/);
  assert.match(svg, />H1</);
  assert.match(svg, />8</);
  assert.match(svg, />37</);
  assert.equal((await w.exportDrawing("D1")).report.rows[0].diameter, 6);
  const partial = await newer.edit([extra], "blind");
  const b = (await open(partial.revision).document()).drawings[0];
  assert.equal(b.ready, false);
  assert.deepEqual(b.rows.map(r => r.number), [1]);
  assert.deepEqual(b.missing.map(r => [r.x, r.y, r.diameter, r.through]), [[58, 32, 4, false]]);
  assert.ok(Number.isInteger(b.missing[0].face));
  assert.match(await readFile((await partial.exportDrawing("D1", "en")).path, "utf8"), /Missing 1/);
  const review = await partial.handoff({ action: "issue", drawings: ["D1"], approval: "pending" });
  assert.deepEqual(review.issues, [{ code: "DRAWING_REVIEW", id: "D1" }]);
  const done = await partial.edit([sheet], "add missing");
  assert.deepEqual((await done.document()).drawings[0].rows.map(r => r.number), [1, 2]);
  const issued = await done.handoff({ action: "issue", drawings: ["D1"], language: "en", approval: "updated" });
  const archive = unzipSync(await readFile((await done.export("project")).path));
  const file = issued.record.files.find(f => f.path.endsWith(".svg"));
  assert.equal(file.sha256, issued.record.drawings[0].sha256);
  assert.match(Buffer.from(archive[file.path]).toString(), />H2</);
  const removed = await done.edit([{ op: "remove_feature", id: "extra" }], "remove blind hole");
  assert.deepEqual((await removed.document()).drawings[0].unresolved.map(r => r.number), [2]);
  await assert.rejects(partial.edit([sheet], "stale"), { status: 409 });
  const clean = await removed.edit([{ op: "remove_drawing", id: "D1" }], "withdraw");
  assert.equal((await clean.document()).drawings, undefined);
  await assert.rejects(clean.exportDrawing("D1"));
  assert.equal((await (await clean.undo()).document()).drawings[0].unresolved.length, 1);
});

test("direct solids support sheets and a replacement at the same location does not inherit a deleted drill ID", async t => {
  const { start } = await fixture(t);
  const w = await start.edit([...initial, sheet], "sheet");
  const changed = await w.edit([{ op: "remove_feature", id: "bore" }, { ...bore, id: "new" }], "replace");
  const d = (await changed.document()).drawings[0];
  assert.equal(d.missing.length, 1);
  assert.equal(d.unresolved[0].number, 1);
  const file = await w.export("step");
  const direct = await changed.importModel(file.path, "import STEP");
  const updated = await direct.edit([sheet], "direct drawing");
  assert.equal((await updated.exportDrawing("D1")).report.rows[0].diameter, 6);
});

test("part selection, translated coordinates, duplicate pattern instances and saved drawings use actual solids", async t => {
  const { start } = await fixture(t);
  const a = await start.edit([set("pitch", 20), stock, feature("pattern", "part.drillGrid", {
    body: "@stock", diameter: 4, xSpacing: { parameter: "pitch" }, ySpacing: 16, xCount: 2, yCount: 2 }),
    feature("group", "assembly.compose", { members: [
      { id: "a", ref: "pattern", translation: [55, -20, 0] }, { id: "b", ref: "stock", translation: [-55, -20, 0] },
    ] })], "group");
  await assert.rejects(a.edit([sheet], "missing member"));
  const part = (await a.document()).assembly.instances[0].partId;
  const b = await a.edit([{ ...sheet, part }], "member");
  const { report } = await b.exportDrawing("D1", "en");
  assert.deepEqual(report.origin, [15, -41]);
  assert.deepEqual(report.rows.map(r => [r.x, r.y]), [[30, 13], [50, 13], [30, 29], [50, 29]]);
  const c = await b.edit([{ op: "set_dimension", id: "pattern", field: "diameter", value: 6 }], "all bores");
  const changed = (await c.document()).drawings[0];
  assert.equal(changed.ready, true);
  assert.deepEqual(changed.rows.map(r => r.diameter), [6, 6, 6, 6]);
  const moved = await c.edit([set("pitch", 24)], "pitch");
  const sheetAfter = (await moved.document()).drawings[0];
  assert.deepEqual(sheetAfter.rows.map(r => [r.number, r.x]), [[1, 28], [2, 52], [3, 28], [4, 52]]);
  const sample = await moved.evaluate([{ operations: [{ op: "set_dimension", id: "pattern", field: "diameter", value: 7 }] }]);
  assert.deepEqual(sample.items[0].drawings[0].rows.map(r => r.diameter), [7, 7, 7, 7]);
});

test("side drilling is flagged for review and cannot be issued as a complete top view", async t => {
  const { start } = await fixture(t);
  const side = feature("side", "part.drill", { body: "@stock", diameter: 4,
    face: { ref: "stock", kind: "faces", selector: { position: "left" } } });
  const model = await start.edit([stock, side, sheet], "side");
  const file = await model.exportDrawing("D1");
  assert.equal(file.report.unsupported.length, 1);
  assert.equal(file.report.rows.length, 0);
  assert.match(await readFile(file.path, "utf8"), /非轴向 1/);
  const review = await model.handoff({ action: "issue", approval: "side bore", drawings: ["D1"] });
  assert.equal(review.issues[0].code, "DRAWING_REVIEW");
  assert.equal((await model.project()).handoffs.length, 0);
});

test("sheet overflow preserves measurements and lost parts can be rebound without blocking a model edit", async t => {
  const { start } = await fixture(t);
  const model = await start.edit([stock, feature("pattern", "part.drillGrid", {
    body: "@stock", diameter: 3, xCount: 5, yCount: 5, xSpacing: 14, ySpacing: 8 }), sheet], "pattern");
  const file = await model.exportDrawing("D1", "en");
  assert.equal(file.report.rows.length, 25);
  assert.equal(file.report.overflow, 1);
  assert.equal(file.report.ready, false);
  assert.match(await readFile(file.path, "utf8"), /Overflow 1/);
  const group = await model.edit([feature("group", "assembly.compose", { members: [
    { ref: "pattern", id: "first" }, { ref: "stock", id: "second", translation: [110, 0, 0] },
  ] })], "replace body");
  const { drawings, assembly } = await group.document();
  assert.equal(drawings[0].error, "PART_MISSING");
  await assert.rejects(group.exportDrawing("D1"));
  const fixed = await group.edit([{ ...sheet, part: assembly.instances[1].partId }], "bind second part");
  assert.equal((await fixed.document()).drawings[0].ready, true);
});
