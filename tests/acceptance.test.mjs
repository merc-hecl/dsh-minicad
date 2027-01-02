import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./feature-fixture.mjs";

const f = (id, command, inputs) => ({ op: "upsert", id, name: id, command, inputs });
const set = (id, value) => ({ op: "set_parameter", id, value });
const check = (id, measurement, limits) => ({ op: "set_check", id, check: { name: id, basis: "Spec 1", measurement, ...limits } });
const block = f("body", "part.box", { length: 28, width: { parameter: "width" }, height: { parameter: "height" } });
const group = f("assy", "assembly.compose", { members: [
  { id: "moving", ref: "body" }, { id: "stop", ref: "body", translation: [0, 30, 0] },
] });

test("engineering acceptance survives failed revisions, independent remeasurement, undo and a correction", async t => {
  const { start, open, invoke } = await fixture(t);
  const first = await start.edit([set("width", 18), set("height", 10), block, group], "parts");
  const [from, to] = (await first.document()).assembly.instances.map(i => i.partId);
  const w = await first.edit([
    check("W", { kind: "size", target: { part: from, one: true }, axis: "y" }, { max: 25 }),
    check("H", { kind: "size", axis: "z" }, { max: 12 }),
    check("N", { kind: "count", entityKind: "solids" }, { expected: 2, tolerance: 0 }),
    check("F", { kind: "clearance", from, to }, { min: 0 }),
  ], "criteria");
  const trial = await w.trial([set("width", 30)]);
  const preview = await invoke("cad_inspect", { expectedRevision: w.revision, modelFile: w.modelFile, runId: trial.runId, pairs: [{ from, to }] });
  assert.equal(preview.fit[0].relation, "contact");
  assert.deepEqual(preview.inspection.summary.failed, ["W"]);
  assert.equal(preview.inspection.items[0].deviation, 5);
  assert.deepEqual(preview.inspection.items[0].parts[0].path, ["moving"]);
  assert.equal((await w.inspect()).inspection.summary.accepted, true);
  const saved = await w.commit(trial.runId, "wide");
  const reopened = open(saved.revision);
  const actual = (await reopened.inspect()).inspection;
  assert.deepEqual(actual, (await reopened.document()).inspection);
  assert.ok((await reopened.graph("check:W")).upstream.includes("part:" + from));
  const tall = await reopened.edit([set("width", 22), set("height", 16)], "tall");
  assert.deepEqual((await tall.inspect()).inspection.summary.failed, ["H"]);
  const final = await tall.edit([set("height", 12)], "corrected");
  assert.equal((await final.inspect()).inspection.summary.passed, 4);
  assert.deepEqual((await (await final.undo()).inspect()).inspection.summary.failed, ["H"]);
  assert.deepEqual((await saved.document()).inspection, actual);
  await assert.rejects(w.inspect());
});

test("unavailable targets and computation errors remain separate from numeric failures", async t => {
  const { start } = await fixture(t);
  const w = await start.edit([set("width", 20), set("height", 2), block,
    check("limit", { kind: "size", axis: "z" }, { min: 3 }),
    check("absent", { kind: "volume", target: { part: "gone", one: true } }, { min: 0 }),
    check("range", { kind: "volume" }, { min: 30, max: 5 }),
  ], "checks");
  const { inspection } = await w.inspect();
  assert.deepEqual(inspection.summary, { total: 3, passed: 0, accepted: false, failed: ["limit"], unresolved: ["absent"], errors: ["range"] });
  assert.equal(inspection.items[0].deviation, -1);
  assert.equal(inspection.items[2].value, undefined);
});
