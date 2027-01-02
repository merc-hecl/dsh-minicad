import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { unzipSync } from "fflate";
import * as cad from "@classcad/smlibwasm";
import { fixture } from "./feature-fixture.mjs";
import { Store } from "../src/kernel/store.js";
import { createWorkspace } from "dsh-minicad/workspace";

const set = value => ({ op: "set_parameter", id: "length", value });
const operations = [set(14),
  { op: "upsert", id: "body", name: "Block", command: "part.box", inputs: { length: { parameter: "length" }, width: 8, height: 3 } },
  { op: "upsert", id: "group", name: "Set", command: "assembly.compose", inputs: { members: [
    { id: "one", ref: "body" }, { id: "two", ref: "body", translation: [20, 0, 0] },
  ] } },
  { op: "set_check", id: "L", check: { basis: "Clearance", measurement: { kind: "size", axis: "x" }, max: 40 } },
];

test("batch evidence covers failed builds and contact and survives verified STEP handoff and relocation", async t => {
  const { start, invoke } = await fixture(t);
  const w = await start.edit(operations, "parts");
  const { directory } = await w.project();
  const [from, to] = (await w.document()).assembly.instances.map(i => i.partId);
  const cases = [16, 20, 24, -1].map(length => ({ id: "L" + length, parameters: { length } }));
  await w.evaluate(cases);
  assert.equal((await w.project()).reports.length, 0);
  const { report, items, summary } = await invoke("cad_evaluate", { modelFile: w.modelFile, expectedRevision: 1, cases,
    queries: [{ kind: "faces", selector: { part: from, position: "top" } }], pairs: [{ from, to }], report: "Length" });
  assert.deepEqual(summary, { total: 4, passed: 2, failed: 1, review: 0, errors: 1, unchecked: 0 });
  assert.deepEqual(items.slice(0, 3).map(i => i.fit[0].relation), ["separated", "contact", "interference"]);
  assert.equal(items[1].queries[0].length, 1);
  assert.equal(items[2].inspection.items[0].deviation, 4);
  assert.equal(items[3].parameters.length, -1);
  assert.equal((await w.project()).head, 1);
  assert.deepEqual((await w.handoff({ action: "issue", checks: ["missing"], reports: ["unknown"] })).issues.map(i => i.code),
    ["CHECK", "REPORT_MISSING", "APPROVAL_REQUIRED"]);
  const failed = await w.edit([set(22)], "exceed");
  assert.equal((await failed.handoff({ action: "issue", approval: "attempt" })).ready, false);
  assert.equal((await failed.project()).handoffs.length, 0);
  await assert.rejects(w.handoff({ action: "issue", approval: "stale" }), { status: 409 });
  await assert.rejects(w.evaluate(cases, { report: "stale" }), { status: 409 });
  const updated = await failed.edit([set(18)], "correct");
  const target = { modelFile: updated.modelFile, expectedRevision: 3, reports: [report.id] };
  const review = await invoke("cad_handoff", { ...target, action: "review" });
  assert.equal(review.readback.solids, 2);
  assert.equal((await updated.project()).handoffs.length, 0);
  const { record } = await invoke("cad_handoff", { ...target, action: "issue", approval: "Checked dimensions" });
  const archive = await updated.export("project");
  const files = unzipSync(await readFile(archive.path));
  const manifest = JSON.parse(Buffer.from(files[record.files[0].path]));
  assert.equal(manifest.parameters.length, 18);
  assert.equal(manifest.reports[0].revision, 1);
  assert.equal(manifest.inspection.summary.accepted, true);
  assert.match(Buffer.from(files[report.files[1].path]).toString(), /check.L.deviation/);
  const bodies = cad.fromStep(Buffer.from(files[record.files[1].path]).toString());
  assert.equal(bodies.length, 2);
  for (const body of bodies) { assert.ok(Math.abs(body.volume - 432) < 0.001); body.dispose(); }
  const destination = join(directory, "portable");
  for (const [name, bytes] of Object.entries(files)) {
    const path = join(destination, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }
  const store = new Store(join(directory, "independent"));
  const opened = await store.dispatch("open_design", { path: destination });
  assert.equal(opened.handoffs[0].approval, "Checked dimensions");
  const restored = createWorkspace((method, args) => store.dispatch(method, { ...args, projectId: opened.id }),
    { modelFile: opened.modelFile, expectedRevision: opened.head });
  assert.equal((await restored.handoff({ action: "review", reports: [report.id] })).ready, true);
  assert.equal((await restored.edit([set(19)], "continued")).revision, 4);
  await writeFile(join(directory, report.files[0].path), "{}");
  assert.equal((await updated.handoff({ action: "review", reports: [report.id] })).issues[0].code, "REPORT_CHANGED");
  await assert.rejects(updated.export("project"));
});
