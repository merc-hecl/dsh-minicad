import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createWorker } from "../src/host/worker.js";
import { createCadTools } from "../src/host/tools.js";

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

test("workbench operations follow the selected workspace while the design keeps its conversation", async t => {
  const { worker, base } = await design(t);
  const { projectId } = base;
  const sessionId = "shared";
  await worker.call("bind", { projectId, sessionId });
  const work = { ...base, fromWorkbench: true, preserveSelection: true };
  const built = await worker.call("execute", { ...work, operations: [
    { op: "upsert", command: "part.box", id: "block", name: "Block", inputs: { length: 10, width: 6, height: 4 } },
  ] });
  const original = { ...work, expectedRevision: built.head };
  const objectId = built.context.objects[0].id;
  await worker.call("set_context", { ...original, patch: { focused: objectId } });
  const fork = await worker.call("workspace", { ...original, action: "fork", name: "B", preserveSelection: false });
  const branch = { ...original, modelFile: fork.modelFile };
  assert.equal(fork.head, original.expectedRevision);
  assert.equal(fork.activeSessionId, sessionId);
  assert.equal(fork.context.focused, null);
  for (const method of ["get", "scene", "process_history", "preview_file", "set_context", "undo", "compare",
    "execute", "apply_panel", "geometry_annotation", "measure", "export"]) {
    await assert.rejects(worker.call(method, { ...original, objectId, patch: { selection: [] } }),
      { code: "WORKSPACE_CONFLICT", status: 409 });
  }
  const trial = await worker.call("validate_commands", { ...original, fromWorkbench: false,
    operations: [{ op: "upsert", command: "part.translate", id: "move", name: "Move", inputs: { body: "@block", by: [2, 0, 0] } }] });
  assert.equal(trial.modelFile, original.modelFile);
  assert.equal((await worker.call("get", { projectId })).modelFile, branch.modelFile);
  const restored = await worker.call("select_model", original);
  assert.equal(restored.activeSessionId, sessionId);
  assert.equal(restored.context.focused, objectId);
  assert.equal(restored.head, 1);
  await assert.rejects(worker.call("geometry_annotation", { ...branch, objectId }), { code: "WORKSPACE_CONFLICT" });
  assert.equal((await worker.call("geometry_annotation", { ...original, objectId })).objectId, objectId);

  const manage = action => worker.call("workspace", { ...branch, action, preserveSelection: false });
  await assert.rejects(manage("archive"), { code: "WORKSPACE_CONFLICT" });
  await worker.call("select_model", branch);
  const archived = await manage("archive");
  assert.equal(archived.modelFile, original.modelFile);
  assert.equal(archived.models.find(model => model.modelFile === branch.modelFile).workspace.archived, true);
  await manage("reopen");
  const reopened = await worker.call("select_model", branch);
  assert.equal(reopened.workspace.archived, false);
  await assert.rejects(manage("adopt"), /Unsupported workspace action/);
  assert.equal(reopened.activeSessionId, sessionId);
  assert.equal((await worker.call("get", { projectId })).modelFile, branch.modelFile);
  assert.equal((await worker.call("get", { ...original, fromWorkbench: false })).head, 1);
  assert.equal((await worker.call("get", { ...branch, fromWorkbench: false })).head, 1);
});

test("a workbench build cannot publish after the user switches to another workspace", async t => {
  const { worker, base, build, ready, release } = await design(t);
  await worker.call("build", { ...base, modelFile: "other.smp", preserveSelection: true, source, parameters: { length: 8 } });
  const rejected = assert.rejects(build({ ...base, fromWorkbench: true }, 20), { code: "WORKSPACE_CONFLICT" });
  await ready(base);
  await worker.call("select_model", { projectId: base.projectId, modelFile: "other.smp", fromWorkbench: true });
  await release();
  await rejected;
  assert.equal((await worker.call("get", base)).head, 0);
  const active = await worker.call("get", { projectId: base.projectId });
  assert.equal(active.modelFile, "other.smp");
  assert.equal(active.head, 1);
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

test("agent sessions and the workbench keep separate models, selections and edit contexts", async t => {
  const { worker, base } = await design(t);
  const { projectId, modelFile } = base;
  const work = { projectId, modelFile, expectedRevision: 1 };
  const project = await worker.call("execute", { ...base, fromWorkbench: true, operations: [
    { op: "component", id: "user", name: "用户" }, { op: "component", id: "assistant", name: "助手" },
    { op: "upsert", command: "part.box", id: "plate", name: "板", inputs: { length: 10, width: 10, height: 4 } },
  ] });
  const object = project.context.active;
  const view = await worker.call("set_context", { ...work, patch: { component: "user", selection: [{ object, kind: "faces", index: 0 }] } });
  const savedSelection = (await worker.call("get", work)).context.selection;
  const branch = await worker.call("workspace", { ...work, action: "fork", preserveSelection: true });
  for (const sessionId of ["a", "b"]) {
    await worker.call("bind", { projectId, sessionId });
    await worker.call("message", { projectId, role: "user", sessionId });
  }
  const tools = createCadTools(worker.call, sessionId => worker.call("by_session", { sessionId }));
  const invoke = (id, name, args) => tools.find(t => t.name === name).execute(args, { agent: { id } });
  const target = { modelFile, expectedRevision: 1 };
  assert.deepEqual((await invoke("a", "cad_relationships", { modelFile })).relationships, []);
  await invoke("a", "cad_set_context", { ...target, patch: { component: "assistant", isolate: object, editing: "plate" } });
  const agent = await invoke("a", "cad_read_project", {});
  assert.equal(agent.context.component, "assistant");
  assert.equal(agent.context.editing, "plate");
  assert.equal(agent.context.selection.length, 0);
  assert.equal((await invoke("b", "cad_read_project", {})).context.component, "root");
  assert.equal((await invoke("a", "cad_context", { ...target, workbench: true })).component, "user");
  assert.equal((await worker.call("get", work)).viewVersion, view.viewVersion);
  await invoke("a", "cad_select_model", { ...target, modelFile: branch.modelFile });
  assert.equal((await worker.call("get", { projectId })).modelFile, modelFile);
  await worker.call("select_model", { projectId, modelFile: branch.modelFile });
  assert.equal((await invoke("b", "cad_read_project", {})).modelFile, modelFile);
  const trial = await invoke("a", "cad_program", { ...target, source: `
    const trial = await workspace.trial([{ op: "upsert", id: "move", name: "移动", command: "part.translate", inputs: { body: "@plate", by: [3, 0, 0] } }]);
    return (await workspace.document(trial.runId)).featureModel.features.at(-1).component;
  ` });
  assert.equal(trial.result, "assistant");
  const original = await worker.call("get", work);
  assert.deepEqual(original.context.selection, savedSelection);
  assert.equal(original.context.component, "user");
  assert.equal(original.head, 1);
  assert.equal((await invoke("a", "cad_read_project", {})).modelFile, branch.modelFile);
  await worker.call("message", { projectId, role: "user", sessionId: "b" });
  assert.equal((await invoke("b", "cad_read_project", {})).modelFile, branch.modelFile);
});
