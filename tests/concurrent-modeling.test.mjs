import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createWorker } from "../src/host/worker.js";

const source = `async function build(p, cad) {
  const plate = cad.Box(p.length, 10, 4).named("Plate");
  cad.checkpoint(plate, "ready");
  if (p.wait) {
    const fs = require("node:fs");
    while (!fs.existsSync(p.wait)) await new Promise(resolve => setTimeout(resolve, 20));
  }
  return plate;
}`;

async function design(t) {
  const dataDir = await mkdtemp(join(tmpdir(), "minicad-parallel-"));
  const worker = createWorker({ dataDir, timeout: 30000 });
  t.after(async () => { await worker.dispose(); await rm(dataDir, { recursive: true, force: true }); });
  const { id: projectId, modelFile, directory } = await worker.call("create");
  const base = { projectId, modelFile, expectedRevision: 0 };
  const wait = join(directory, "release");
  const build = (target, length, signal) => worker.call("build", {
    ...target, preserveSelection: true, source, parameters: { length, wait },
  }, signal);
  const ready = async (target, previous) => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const run = worker.processState(target);
      if (run?.steps.length && run.id !== previous && run.phase === "working") return run;
      await delay(20);
    }
    assert.fail("No live checkpoint for " + target.modelFile);
  };
  return { worker, base, build, ready, release: () => writeFile(wait, "go") };
}

test("two independent builds overlap and preserve foreground edits, selection and session metadata", async t => {
  const { worker, base, build, ready, release } = await design(t);
  const { projectId } = base;
  const left = { ...base, modelFile: "left.smp" }, right = { ...base, modelFile: "right.smp" };
  const results = Promise.allSettled([build(left, 10), build(right, 20)]);
  await Promise.all([ready(left), ready(right)]);
  await worker.call("bind", { projectId, sessionId: "a" });
  const edit = { ...base, fromWorkbench: true, operations: [
    { op: "upsert", command: "part.box", id: "part", name: "底板", inputs: { length: 15, width: 10, height: 4 } },
  ] };
  const preview = await worker.call("execute", { ...edit, commit: false });
  assert.ok(preview.preview);
  assert.equal((await worker.call("get", base)).head, 0);
  const applied = await worker.call("execute", edit);
  assert.equal(applied.revisions[0].actor, "user");
  await worker.call("select_model", right);
  await release();
  for (const result of await results) assert.equal(result.status, "fulfilled", result.reason?.message);
  const current = await worker.call("by_session", { sessionId: "a" });
  assert.equal(current.selectedModelFile, right.modelFile);
  assert.equal(current.models.length, 3);
  for (const [file, volume] of [[base, 600], [left, 400], [right, 800]]) {
    const saved = await worker.call("get", file);
    assert.equal(saved.head, 1);
    assert.equal(saved.workingTreeChanged, false);
    assert.ok(Math.abs(saved.design.metrics.volume - volume) < 1e-6);
  }
});

test("a foreground edit wins against a stale build on the same model", async t => {
  const { worker, base, build, ready, release } = await design(t);
  const rejected = assert.rejects(build(base, 10), error => error.code === "REVISION_CONFLICT" &&
    error.details.expectedRevision === 0 && error.details.actualRevision === 1);
  const live = await ready(base);
  await worker.call("edit", { ...base, fromWorkbench: true, operations: [{ op: "box", size: [8, 10, 4], name: "用户" }] });
  await release();
  await rejected;
  const saved = await worker.call("get", base);
  assert.equal(saved.head, 1);
  assert.equal(saved.revisions[0].actor, "user");
  assert.ok(Math.abs(saved.design.metrics.volume - 320) < 1e-6);
  assert.equal(saved.workingTreeChanged, false);
  const history = await worker.call("process_history", base);
  assert.equal(history.find(run => run.id === live.id).phase, "error");
  assert.equal(history.find(run => run.actor === "user").phase, "done");
});

test("simultaneous publishers cannot replace a revision or commit a trial twice", async t => {
  const { worker, base, build, ready, release } = await design(t);
  const first = build(base, 8);
  const run = await ready(base);
  const writes = Promise.allSettled([first, build(base, 16)]);
  await ready(base, run.id);
  await release();
  const results = await writes;
  assert.equal(results.filter(item => item.status === "fulfilled").length, 1);
  assert.equal(results.find(item => item.status === "rejected").reason.code, "REVISION_CONFLICT");
  const saved = await worker.call("get", base);
  assert.deepEqual(saved.design.metrics, results.find(item => item.status === "fulfilled").value.design.metrics);
  const target = { ...base, expectedRevision: 1 };
  const { runId } = await worker.call("edit", { ...target, operations: [{ op: "translate", by: [5, 0, 0] }], commit: false });
  const commits = await Promise.allSettled([worker.call("commit", { ...target, runId }), worker.call("commit", { ...target, runId })]);
  assert.equal(commits.filter(item => item.status === "fulfilled").length, 1);
  assert.equal(commits.find(item => item.status === "rejected").reason.code, "CANDIDATE_NOT_PENDING");
  assert.equal((await worker.call("process_state", base)).phase, "done");
  assert.equal((await worker.call("get", base)).head, 2);
});

test("cancelling a running or queued job leaves a concurrent build on the same model intact", async t => {
  const { worker, base, build, ready, release } = await design(t);
  const first = new AbortController(), queued = new AbortController();
  const cancelled = assert.rejects(build(base, 10, first.signal), /cancelled/);
  const a = await ready(base);
  const remaining = build(base, 12);
  const b = await ready(base, a.id);
  assert.notEqual(a.id, b.id);
  const skipped = assert.rejects(build(base, 18, queued.signal), /cancelled/);
  queued.abort();
  first.abort();
  await Promise.all([skipped, cancelled]);
  assert.equal(worker.processState(base).id, b.id);
  await release();
  assert.equal((await remaining).head, 1);
  const history = await worker.call("process_history", base);
  assert.equal(history.length, 2);
  assert.equal(history.find(run => run.id === a.id).phase, "stopped");
  assert.equal(history.find(run => run.id === b.id).phase, "done");
});
