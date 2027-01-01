import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as cad from "@classcad/smlibwasm";
import { fixture } from "./feature-fixture.mjs";

const f = (id, command, inputs) => ({ op: "upsert", id, name: id, command, inputs });
const group = (id, members) => f(id, "assembly.compose", { members });
const set = (id, value) => ({ op: "set_parameter", id, value });
const prop = (id, properties) => ({ op: "properties", object: "feature:" + id, properties });
const independent = (id, member, newId, code) => ({ op: "make_independent", id, member, newId, code });
const replace = (id, member, ref) => ({ op: "replace_member", id, member, ref });
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, a + " ≠ " + b);
const counts = assembly => Object.fromEntries(assembly.bom.map(row => [row.code, row.quantity]));
const parts = assembly => assembly.instances.filter(item => item.partId);
const paths = assembly => Object.fromEntries(parts(assembly).map(item => [item.path.join("/"), item.partId]));
const pin = f("pin", "part.cylinder", { radius: 4, height: { parameter: "length" } });
const plate = f("plate", "part.box", { length: 20, width: 12, height: 3 });
const unit = group("unit", [{ id: "seat", ref: "plate" }, { id: "shaft", ref: "pin", translation: [0, 0, 7] }]);
const left = { id: "left", ref: "unit", name: "L" };
const right = { id: "right", ref: "unit", translation: [{ parameter: "pitch" }, 0, 0], rotation: [30, 0, 45] };
const build = [set("length", 10), set("pitch", 40), pin, plate, prop("pin", { code: "P-01", material: "Cu" }),
  prop("plate", { code: "B-01" }), unit, prop("unit", { code: "A-01" }), group("product", [left, right])];

async function readback(w, count, volume, scope) {
  const file = await w.export("step", undefined, scope);
  const bytes = await readFile(file.path);
  cad.scope(() => {
    const shapes = [cad.fromStep(bytes)].flat();
    assert.ok(shapes.every(shape => shape.isValid()));
    assert.equal(shapes.reduce((sum, shape) => sum + shape.solids().length, 0), count);
    close(shapes.reduce((sum, shape) => sum + shape.volume, 0), volume);
  });
  return file.report;
}

test("nested occurrences share definitions, trace rotated geometry and keep identities when slots reorder", async t => {
  const { start, open, invoke } = await fixture(t);
  const spec = await invoke("cad_command_schema", { command: "assembly.compose" });
  assert.deepEqual(spec.fields[0].contract.schema.items.required, ["id", "ref"]);
  const saved = await start.edit(build, "assembly");
  const doc = await invoke("cad_document", { modelFile: saved.modelFile });
  const initial = paths(doc.assembly);
  assert.deepEqual(counts(doc.assembly), { "P-01": 2, "B-01": 2 });
  assert.equal(doc.assembly.definitions.find(d => d.id === "unit").quantity, 2);
  assert.equal(doc.assembly.bom.find(d => d.id === "pin").material, "Cu");
  assert.equal(doc.objects.filter(o => o.visible).length, 4);
  const side = (await saved.geometry("faces")).items.findLast(f => f.type === "cylinder");
  const trace = await saved.trace(side.id);
  assert.deepEqual(trace.occurrence.path, ["right", "shaft"]);
  assert.deepEqual(trace.occurrence.uses, [["left", "shaft"], ["right", "shaft"]]);
  assert.equal(trace.dimensions[0].id, "pin");
  const graph = await saved.graph("parameter:pitch");
  assert.deepEqual(graph.dependentParts.sort(), [initial["right/seat"], initial["right/shaft"]].sort());
  const trial = await saved.trial([set("length", 12)]);
  assert.deepEqual(trial.review.assembly.changes.map(c => c.path), trace.occurrence.uses);
  close(trial.metrics.volume, 2 * (720 + 16 * Math.PI * 12));
  assert.deepEqual(paths((await saved.document(trial.runId)).assembly), initial);
  assert.equal((await saved.project()).head, 1);
  await saved.commit(trial.runId, "both");
  const next = await open(2).edit([group("product", [right, left]), set("pitch", 60)], "reorder");
  assert.deepEqual(paths((await next.document()).assembly), initial);
  close((await next.project()).design.parts.find(p => p.id === initial["right/seat"]).center[0], 60);
  await readback(next, 4, 2 * (720 + 16 * Math.PI * 12));
  await assert.rejects(saved.edit([set("pitch", 20)], "stale"), { status: 409 });
});

test("independent subassemblies retain shared children until detached, replacement keeps pose, undo restores the branch", async t => {
  const { start, open } = await fixture(t);
  const saved = await start.edit(build, "build");
  const split = await saved.edit([independent("product", "right", "local", "A-02")], "independent placement");
  assert.deepEqual(counts((await split.document()).assembly), { "P-01": 2, "B-01": 2 });
  const different = await split.edit([independent("local", "shaft", "short", "P-02"),
    { op: "set_dimension", id: "short", field: "height", value: 6 }], "shorten right");
  const changed = await open(3).edit([set("length", 13)], "change shared");
  const doc = await changed.document();
  assert.deepEqual(counts(doc.assembly), { "P-01": 1, "P-02": 1, "B-01": 2 });
  const bodies = (await changed.project()).design.parts;
  const values = paths(doc.assembly);
  close(bodies.find(b => b.id === values["left/shaft"]).volume, 16 * Math.PI * 13);
  close(bodies.find(b => b.id === values["right/shaft"]).volume, 16 * Math.PI * 6);
  const original = parts(doc.assembly).find(p => p.ref === "short");
  const trial = await changed.trial([replace("local", "shaft", "pin")]);
  const replacement = (await changed.document(trial.runId)).assembly;
  assert.deepEqual(parts(replacement).find(p => p.owner === "local" && p.member === "shaft").placements, original.placements);
  assert.deepEqual(trial.review.assembly.changes, [{ path: ["right", "shaft"], change: "replaced", from: "P-02", to: "P-01" }]);
  const joined = await changed.commit(trial.runId, "replace");
  const final = await joined.document();
  assert.deepEqual(counts(final.assembly), { "B-01": 2, "P-01": 2 });
  assert.deepEqual(final.objects.filter(o => o.visible).map(o => o.ref), Array(4).fill("product"));
  const undone = await joined.undo();
  assert.deepEqual((await undone.document()).assembly, doc.assembly);
  const restored = await (await undone.redo()).restore(different.revision);
  await readback(restored, 4, 2 * 720 + 16 * Math.PI * 16);
});

test("detaching a feature chain copies constrained values, expressions and face bindings without affecting the source", async t => {
  const { start } = await fixture(t);
  const sketch = f("section", "sketch.rectangle", { width: { parameter: "width" }, height: 16 });
  const slab = f("slab", "part.extrude", { profile: "@section", height: 5 });
  const a = await start.edit([set("half", 12), set("width", { expression: "2 * half" }), sketch, slab], "profile");
  const index = (await a.geometry("faces")).items.findIndex(f => f.normal[2] > 0.99);
  const drilled = f("bore", "part.drill", { body: "@slab", diameter: 4, face: { ref: "slab", kind: "faces", index } });
  const b = await a.edit([drilled, group("pair", [{ id: "a", ref: "bore" }, { id: "b", ref: "bore", translation: [50, 0, 0] }])], "pair");
  const c = await b.edit([independent("pair", "b", "copy", "P2")], "detach");
  const copy = (await c.document()).featureModel.features.find(f => f.id === "copy");
  assert.notEqual(copy.inputs.face.ref, "slab");
  const next = await c.edit([set("half", 15), { op: "set_dimension", id: "copy", field: "diameter", value: 6 }, { op: "rebuild" }], "edit both");
  const [first, second] = (await next.project()).design.parts;
  close(first.volume, (30 * 16 - Math.PI * 4) * 5);
  close(second.volume, (24 * 16 - Math.PI * 9) * 5);
  assert.deepEqual((await next.graph("parameter:half")).dependentParts, [first.id]);
});

test("external definitions refresh independently, preserve archived sources and omit reference quantities from delivery", async t => {
  const { start, open } = await fixture(t);
  const { directory } = await start.project();
  await mkdir(join(directory, "resources"), { recursive: true });
  const file = "resources/insert.step";
  const write = height => writeFile(join(directory, file), cad.scope(() => cad.toStep(cad.Box(6, 8, height))));
  await write(4);
  const a = await start.edit([f("vendor", "files.stepImport", { file }), prop("vendor", { code: "V1" }), plate,
    prop("plate", { reference: true }), group("set", [{ id: "a", ref: "vendor", translation: [-18, 0, 0] },
      { id: "b", ref: "vendor", translation: [18, 0, 0] }, { id: "fixture", ref: "plate" }])], "import");
  const b = await a.edit([independent("set", "b", "revised", "V2")], "separate");
  await write(7);
  const trial = await b.trial([{ op: "update_external", id: "revised", file }]);
  assert.deepEqual(trial.review.assembly.changes.map(c => c.path), [["b"]]);
  await b.commit(trial.runId, "refresh");
  const c = await open(3).edit([{ op: "rebuild" }], "reopen");
  const { assembly, product } = await c.document();
  assert.equal(product.references, 1);
  assert.deepEqual(counts(assembly), { V1: 1, V2: 1 });
  const hashes = assembly.definitions.flatMap(d => d.external?.map(e => e.sha256) ?? []);
  assert.equal(new Set(hashes).size, 2);
  const report = await readback(c, 2, 6 * 8 * 11);
  assert.equal(report.excluded.length, 1);
  assert.equal(report.sources.length, 2);
  await readback(c, 3, 6 * 8 * 11 + 720, "all");
});

test("ambiguous identities, invalid references, recursive assemblies and invalid poses cannot change a saved assembly", async t => {
  const { start } = await fixture(t);
  const saved = await start.edit(build, "valid");
  const before = await saved.document();
  for (const op of [prop("plate", { code: "P-01" }), group("product", [left, left]), replace("unit", "seat", "product"),
    replace("product", "unknown", "plate"), replace("product", "left", "unknown"), independent("product", "right", "plate", "new"),
    group("product", [{ id: "bad", ref: "unit", rotation: [10, 20] }])]) {
    await assert.rejects(saved.edit([op], "reject"));
    assert.equal((await saved.project()).head, 1);
  }
  await assert.rejects(saved.edit([{ op: "suppress", id: "pin", suppressed: true },
    replace("product", "left", "pin")], "blocked member"));
  assert.deepEqual((await saved.document()).assembly, before.assembly);
});

test("nested placements track only the affected paths and missing members can be rebound in a preview", async t => {
  const { start } = await fixture(t);
  const saved = await start.edit([...build, set("offset", 9), group("unit", [
    { id: "seat", ref: "plate" }, { id: "shaft", ref: "pin", translation: [0, 0, { parameter: "offset" }] },
  ])], "nested placement");
  const a = (await saved.document()).assembly;
  const ids = paths(a);
  assert.deepEqual((await saved.graph("parameter:offset")).dependentParts.sort(), [ids["left/shaft"], ids["right/shaft"]].sort());
  const moved = await saved.trial([set("offset", 14)]);
  assert.deepEqual(moved.review.assembly.changes.map(item => item.path), [["left", "shaft"], ["right", "shaft"]]);
  const invalid = replace("unit", "shaft", "gone");
  const issue = (await saved.diagnose([invalid])).issue;
  assert.deepEqual(issue.input.path, [1]);
  const fix = issue.choices.find(c => c.operations[0].value.ref === "plate");
  const repaired = await saved.trial([invalid, ...fix.operations]);
  assert.deepEqual(counts((await saved.document(repaired.runId)).assembly), { "B-01": 4 });
  assert.equal((await saved.project()).head, 1);
  const marked = await saved.trial([{ op: "properties", object: "part:" + ids["left/shaft"], properties: { reference: true } }]);
  assert.deepEqual(counts((await saved.document(marked.runId)).assembly), { "P-01": 1, "B-01": 2 });
  const metadata = await saved.trial([prop("pin", { material: "Al", code: "P-02" })]);
  assert.equal(metadata.review.assembly.changes.length, 2);
  assert.equal(metadata.review.assembly.bom.find(item => item.code === "P-02").material, "Al");
});

test("a selected body from an imported set remains identifiable after STEP body reordering", async t => {
  const { start } = await fixture(t);
  const { directory } = await start.project();
  await mkdir(join(directory, "resources"), { recursive: true });
  const file = "resources/bodies.step";
  const write = swap => writeFile(join(directory, file), cad.scope(() => {
    const block = cad.Box(11, 8, 3), pin = cad.Cylinder(4, 9).translate(35, 0, 0);
    block.name = "Block";
    pin.name = "Pin";
    return cad.toStep(swap ? [pin, block] : [block, pin]);
  }));
  await write(false);
  const saved = await start.edit([f("kit", "files.stepImport", { file }), f("block", "assembly.part", { body: { ref: "kit", item: 0 } }),
    group("set", [{ id: "front", ref: "block" }, { id: "rear", ref: "block", translation: [20, 0, 0] }])], "select a body");
  const ids = paths((await saved.document()).assembly);
  await write(true);
  const next = await saved.edit([{ op: "update_external", id: "kit", file }], "swap order");
  assert.deepEqual(paths((await next.document()).assembly), ids);
  await readback(next, 2, 2 * 11 * 8 * 3);
});
