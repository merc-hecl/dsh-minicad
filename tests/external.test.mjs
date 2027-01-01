import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as cad from "@classcad/smlibwasm";
import { unzipSync } from "fflate";
import { fixture } from "./feature-fixture.mjs";
import { Store } from "../src/kernel/store.js";
import { createWorkspace } from "dsh-minicad/workspace";

const feature = (id, command, inputs) => ({ op: "upsert", id, command, name: id, inputs });
const drill = feature("cut", "part.drill", { body: "@source", x: -12, diameter: 3 });
const update = props => ({ op: "update_external", id: "source", ...props });
const hash = data => createHash("sha256").update(data).digest("hex");
const close = (v, expected) => assert.ok(Math.abs(v - expected) < 1e-5, v + " ≠ " + expected);
const source = async workspace => (await workspace.document()).featureModel.features[0].external;

async function project(t) {
  const tools = await fixture(t);
  const { directory, modelFile } = await tools.start.project();
  await mkdir(join(directory, "resources"), { recursive: true });
  return { ...tools, directory, modelFile };
}

test("STEP replacement checks planes and bores, preserves downstream edits and verifies candidate inputs", async t => {
  const { start, open, directory, modelFile, invoke } = await project(t);
  const path = "resources/stock.stp", file = join(directory, path);
  const blank = (x, radius, h) => cad.toStep(cad.Box(56, 36, h).cut(cad.Cylinder(radius, 20).translate(x, 0, 0)));
  const original = blank(9, 2, 8), replacement = blank(6, 2.5, 12);
  await writeFile(file, original);
  const saved = await start.edit([feature("source", "files.stepImport", { file: path }), drill], "import");
  const first = await source(saved);
  assert.equal(first.sha256, hash(original));
  const face = (await saved.geometry("faces")).items.find(f => f.normal?.[0] > 0.99);
  assert.equal((await saved.trace(face.id)).features.find(f => f.id === "source").external.sha256, first.sha256);
  await writeFile(file, replacement);
  const rebuild = await saved.validate([{ op: "rebuild" }]);
  close(rebuild.metrics.volume, (56 * 36 - Math.PI * (4 + 2.25)) * 8);
  const operations = [update({ file: path })];
  const preview = await saved.trial(operations);
  const [review] = preview.review.external;
  assert.deepEqual(review.affected, ["cut"]);
  assert.equal(review.previous.sha256, first.sha256);
  const bore = review.changes.find(d => d.kind === "hole");
  assert.equal(bore.status, "moved");
  close(bore.shift, 3);
  close(bore.diameterDelta, 1);
  const planes = review.changes.filter(d => d.kind === "plane");
  assert.equal(planes.length, 2);
  for (const plane of planes) close(plane.shift, 2);
  await writeFile(file, original);
  await assert.rejects(saved.commit(preview.runId, "stale"), { status: 409 });
  await assert.rejects(saved.edit([update({ file: path, expectedSha256: review.sha256 })], "file changed"),
    { code: "EXTERNAL_FILE_CHANGED" });
  assert.equal((await saved.project()).head, 1);
  await writeFile(file, replacement);
  const revised = await saved.edit(operations, "refresh");
  assert.equal((await source(revised)).previous.revision, 1);
  await unlink(file);
  const reopened = await open(2).edit([{ op: "rebuild" }], "rebuild");
  const expected = (56 * 36 - Math.PI * (6.25 + 2.25)) * 12;
  close((await reopened.project()).design.metrics.volume, expected);
  assert.equal((await reopened.geometry("holes")).items.length, 2);
  const finished = await reopened.export("step");
  close(cad.fromStep(await readFile(finished.path, "utf8")).volume, expected);
  assert.equal(finished.report.sources[0].sha256, hash(replacement));
  assert.ok((await readFile(finished.path, "utf8")).includes("STEP SHA256 " + hash(replacement)));
  const exact = await invoke("cad_export", { featureId: "source", format: "step", modelFile, revision: 1 });
  assert.equal(await readFile(exact.path, "utf8"), original);
  assert.match(exact.downloadUrl, /featureId=source/);
  await assert.rejects(reopened.exportSource("source", "sc"));
  await assert.rejects(reopened.edit([update({ parameters: [{ name: "x", expression: "2" }] })], "invalid"));
});

test("a different STEP file can remove holes or leave a non-unique replacement", async t => {
  const { start, directory } = await project(t);
  const blank = cad.Box(50, 34, 6);
  const bore = x => cad.Cylinder(3, 12).translate(x, 0, 0);
  for (const [file, shape] of [["a", blank.cut(bore(0))], ["b", blank], ["c", blank.cut(bore(9)).cut(bore(-9))]])
    await writeFile(join(directory, "resources", file + ".step"), cad.toStep(shape));
  const saved = await start.edit([feature("source", "files.stepImport", { file: "resources/a.step" })], "import");
  const refresh = file => saved.validate([update({ file: "resources/" + file + ".step" })]);
  const missing = (await refresh("b")).review.external[0];
  assert.equal(missing.changes[0].status, "missing");
  const ambiguous = (await refresh("c")).review.external[0];
  assert.equal(ambiguous.changes.find(change => change.from)?.status, "ambiguous");
  assert.equal(ambiguous.changes.filter(change => change.status === "added").length, 2);
  assert.equal((await saved.geometry("holes")).items.length, 1);
});

test("reordered STEP components retain their selected body and a missing component identifies affected features", async t => {
  const { start, directory } = await project(t);
  const a = cad.Box(8, 12, 10).named("First"), b = cad.Box(16, 15, 5).translate(30, 0, 0).named("Other");
  const changed = cad.Box(8, 12, 16).named("First");
  const path = "resources/components.step", file = join(directory, path);
  await writeFile(file, cad.toStep([a, b]));
  const saved = await start.edit([feature("source", "files.stepImport", { file: path }),
    feature("extract", "part.item", { body: { ref: "source", item: 0 } })], "select component");
  const model = (await saved.document()).featureModel;
  const uid = model.features[0].outputs[0].uid;
  await writeFile(file, cad.toStep([b, changed]));
  const operations = [update({ file: path })];
  const next = await saved.edit(operations, "reorder");
  const design = (await next.project()).design;
  assert.equal(design.featureModel.features[0].outputs[1].uid, uid);
  assert.deepEqual(design.review.external[0].changes.map(d => d.from.name), ["First", "First"]);
  close(design.metrics.volume, 8 * 12 * 16);
  await writeFile(file, cad.toStep([b, a.named("Replaced")]));
  const failed = await next.diagnose(operations);
  assert.deepEqual(failed.external[0].affected, ["extract"]);
  await assert.rejects(next.trial(operations), error => {
    assert.equal(error.code, "INSTANCE_MISSING");
    assert.deepEqual(error.details.external[0].affected, ["extract"]);
    return true;
  });
  assert.equal((await next.project()).head, 2);
});

test("STEP face edits survive a refresh and exports identify only the source used in the output", async t => {
  const { start, directory, call, modelFile } = await project(t);
  const path = "resources/body.step";
  await writeFile(join(directory, path), cad.toStep(cad.Box(32, 16, 8)));
  await writeFile(join(directory, "resources/other.step"), cad.toStep(cad.Cylinder(7, 12)));
  const base = feature("source", "files.stepImport", { file: path });
  const imported = await start.edit([feature("other", "files.stepImport", { file: "resources/other.step" }), base], "parts");
  const index = (await imported.geometry("faces")).items.findIndex(f => f.normal?.[2] > 0.99);
  const faces = [{ ref: "source", kind: "faces", index }];
  const resized = await imported.edit([feature("extend", "part.moveFaces", { body: "@source", faces, by: [0, 0, 2] })], "move face");
  close((await resized.project()).design.metrics.sizeZ, 10);
  await writeFile(join(directory, path), cad.toStep(cad.Box(38, 16, 8)));
  const operations = [base, update({ file: path })];
  const preview = await call("execute", { fromWorkbench: true, modelFile, expectedRevision: 2, operations, scene: true, commit: false });
  close(preview.metrics.sizeZ, 10);
  assert.deepEqual(preview.review.external[0].affected, ["extend"]);
  const changed = await resized.edit(operations, "replace");
  const output = await changed.export("step");
  assert.deepEqual(output.report.sources.map(f => f.id), ["source"]);
  close(cad.fromStep(await readFile(output.path)).volume, 38 * 16 * 10);
  const { results: [request] } = await changed.query([{ command: "files.stepExport", inputs: { bodies: ["@extend"] } }]);
  assert.deepEqual(request.sources, output.report.sources);
  assert.ok((await readFile(request.path, "utf8")).includes(request.sources[0].sha256));
});

const cli = process.env.MINICAD_SOLIDCRAFT_CLI;
function native(commands, args) {
  const input = JSON.stringify({ commands: commands.map(([command, params]) => ({ command, params })) });
  return JSON.parse(execFileSync(cli, ["run", "-", "--quiet", "--results", "--param-check", "strict", ...args],
    { input, windowsHide: true, encoding: "utf8" })).at(-1);
}

test("SolidCraft user parameters survive reopen, detached edits, write-back and archived rebuilds",
  { skip: !cli && "Set MINICAD_SOLIDCRAFT_CLI to run native integration" }, async t => {
    const { start, open, directory, modelFile, invoke } = await project(t);
    const path = "resources/extrusion.sc", file = join(directory, path);
    native([
      ["parameters.add", { name: "thick", expression: "7 mm" }],
      ["sketch.create", { plane: "XY", name: "Profile" }],
      ["sketch.rectangle.center", { center: [0, 0], corner: [24, 15] }],
      ["sketch.finish", {}], ["solid.extrude", { distance: "thick", name: "Stock" }],
      ["document.inspect", {}],
    ], ["--save", file]);
    const original = await readFile(file);
    const first = await start.edit([feature("source", "files.solidcraft", { file: path }), drill], "import");
    const edit = (expression, writeBack) => [update({ parameters: [{ name: "thick", expression }], writeBack })];
    const input = await source(first);
    assert.equal(input.sha256, hash(original));
    assert.equal(input.document.sketches.length, 1);
    const detached = await first.edit(edit("9 mm", false), "local native edit");
    assert.deepEqual(await readFile(file), original);
    assert.equal((await source(detached)).document.parameters[0].value, 9);
    const target = { modelFile, expectedRevision: 2 };
    const trial = await invoke("cad_execute", { ...target, operations: edit("11 mm", true), commit: false, summary: "thickness" });
    assert.deepEqual(await readFile(file), original);
    const state = await detached.document(trial.runId);
    assert.equal(state.featureModel.features[0].external.document.parameters[0].value, 11);
    await writeFile(file, Buffer.concat([original, Buffer.from("changed")]));
    await assert.rejects(detached.commit(trial.runId, "stale"), { status: 409 });
    await assert.rejects(detached.trial(edit("12 mm", true)), { code: "EXTERNAL_FILE_CHANGED" });
    await writeFile(file, original);
    await assert.rejects(detached.edit(edit("missing + 1", true), "bad"), { code: "SOLIDCRAFT_FAILED" });
    assert.deepEqual(await readFile(file), original);
    assert.equal((await detached.project()).head, 2);
    const valid = await detached.trial(edit("11 mm", true));
    const result = await detached.commit(valid.runId, "publish");
    const doc = native([["document.inspect", {}]], ["--in", file]);
    assert.equal(doc.params.find(p => p.name === "thick").value, 11);
    assert.deepEqual(doc.timeline.map(f => f.type), ["Sketch", "ExtrudeFeature"]);
    assert.equal(doc.sketches[0].name, "Profile");
    assert.deepEqual(await readFile((await result.exportSource("source", "sc")).path), await readFile(file));
    const step = await result.exportSource("source", "step");
    close(cad.fromStep(await readFile(step.path, "utf8")).volume, 48 * 30 * 11);
    assert.equal(step.report.source.sha256, hash(await readFile(file)));
    assert.ok((await readFile(step.path, "utf8")).includes("SC SHA256 " + step.report.source.sha256));
    const branch = await result.fork({ name: "machining" });
    await unlink(file);
    const local = await branch.edit([{ op: "set_dimension", id: "cut", field: "diameter", value: 4 }], "resize local bore");
    close((await local.project()).design.metrics.volume, (48 * 30 - Math.PI * 4) * 11);
    const archived = unzipSync(await readFile((await local.export("zip")).path));
    const sourceFile = await source(local);
    assert.equal(hash(archived[sourceFile.nativeAsset]), sourceFile.sha256);
    assert.equal(hash(archived["features/assets/" + sourceFile.stepSha256]), sourceFile.stepSha256);
    const rebuilt = await open(3).edit([{ op: "rebuild" }], "rebuild");
    close((await rebuilt.project()).design.metrics.volume, (48 * 30 - Math.PI * 2.25) * 11);
    const full = unzipSync(await readFile((await rebuilt.export("project")).path));
    const destination = join(dirname(directory), "portable");
    for (const [name, bytes] of Object.entries(full)) {
      const path = join(destination, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes);
    }
    const store = new Store(join(dirname(directory), "handoff"));
    const reopened = await store.dispatch("open_design", { path: destination });
    const workspace = createWorkspace((method, args) => store.dispatch(method, { ...args, projectId: reopened.id }),
      { modelFile, expectedRevision: reopened.head });
    const edited = await workspace.edit(edit("13 mm", false), "edit after handoff");
    close((await edited.project()).design.metrics.volume, (48 * 30 - Math.PI * 2.25) * 13);
    assert.equal((await source(edited)).document.timeline.length, 2);
  });
