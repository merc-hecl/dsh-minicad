import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as cad from "@classcad/smlibwasm";
import { fixture } from "./feature-fixture.mjs";

const feature = (id, command, inputs) => ({ op: "upsert", id, name: id, command, inputs });
const group = (id, members, mates) => feature(id, "assembly.compose", { members, mates });
const slot = (id, ref, translation) => ({ id, ref, ...(translation && { translation }) });
const ground = child => ({ id: "anchor", kind: "fixed", child });
const set = (id, value) => ({ op: "set_parameter", id, value });
const mate = (id, mate) => ({ op: "set_mate", id, mate });
const remove = (id, mateId) => ({ op: "remove_mate", id, mateId });
const pose = (id, mateId, value) => ({ op: "set_pose", id, mateId, value });
const z = { origin: [0, 0, 0], axis: [0, 0, 1] };
const x = { origin: [0, 0, 0], axis: [1, 0, 0] };
const box = feature("box", "part.box", { length: 8, width: 6, height: 4 });
const ends = { parent: "a", child: "b" };
const pair = [slot("a", "box"), slot("b", "box", [2, 1, 15])];
const joint = { id: "slide", kind: "slider", ...ends, base: x, value: 0, limits: { min: 0, max: 24 } };
const seat = { id: "seat", kind: "flush", ...ends, base: { face: 1 }, follower: { face: 0 } };
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-5, actual + " ≠ " + expected);
const ids = assembly => assembly.instances.filter(i => i.partId).map(i => i.partId);
const read = async (w, runId) => (await w.document(runId)).assembly;

async function fit(w, runId) {
  const [from, to] = ids(await read(w, runId));
  return (await w.fit([{ from, to }], 0.001, runId)).items[0];
}

test("face mates rebuild parametrically and distinguish contact, clearance and interference without publishing trials", async t => {
  const { start, open } = await fixture(t);
  const block = feature("block", "part.box", { length: 14, width: 12, height: { parameter: "height" } });
  const w = await start.edit([box, set("height", 4), block,
    group("g", [slot("a", "block"), pair[1]], [ground("a"), seat])], "mate");
  const first = await read(w);
  assert.equal(first.dof, 3);
  assert.equal(first.mobility[1].translations.length, 2);
  assert.equal(first.mobility[1].rotations.length, 1);
  assert.equal((await fit(w)).relation, "contact");
  const update = await w.edit([set("height", 10), set("gap", 2.5),
    mate("g", { ...seat, kind: "offset", value: { parameter: "gap" } })], "offset");
  const result = await fit(open(update.revision));
  assert.equal(result.relation, "separated");
  close(result.distance, 2.5);
  assert.deepEqual((await update.graph("parameter:gap")).dependentParts, [ids(first)[1]]);
  assert.equal((await update.graph("parameter:height")).dependentParts.length, 2);
  const trial = await update.trial([set("gap", -1)]);
  const conflict = await fit(update, trial.runId);
  assert.equal(conflict.relation, "interference");
  close(conflict.interferenceVolume, 48);
  assert.deepEqual(trial.review.assembly.changes.map(c => c.path), [["b"]]);
  assert.equal((await fit(update)).relation, "separated");
  const rebuilt = await update.edit([{ op: "rebuild" }], "rebuild");
  const output = await rebuilt.export("step");
  const bytes = await readFile(output.path);
  cad.scope(() => {
    const parts = [cad.fromStep(bytes)].flat();
    assert.equal(parts.length, 2);
    close(parts[0].distanceTo(parts[1]), 2.5);
  });
});

test("coaxial and planar mates compose on rotated instances and report the remaining spin", async t => {
  const { start } = await fixture(t);
  const axis = { id: "axis", kind: "coaxial", ...ends, base: { face: 0 }, follower: { face: 0 } };
  const cylinder = feature("shaft", "part.cylinder", { radius: 2, height: 6 });
  const w = await start.edit([cylinder, group("g", [
    { ...slot("a", "shaft", [4, 20, 8]), rotation: [0, 90, 0] }, slot("b", "shaft", [18, 2, 0])],
  [ground("a"), axis])], "coaxial");
  assert.equal((await read(w)).dof, 2);
  const seated = await w.edit([mate("g", { ...seat, base: { face: 2 }, follower: { face: 1 } })], "locate");
  const assembly = await read(seated);
  assert.equal(assembly.dof, 1);
  close(Math.abs(assembly.mobility[1].rotations[0][0]), 1);
  const { design } = await seated.project();
  [10, 20, 8].forEach((v, i) => close(design.parts[1].center[i], v));
  assert.equal((await fit(seated)).relation, "contact");
  const trial = await seated.trial([remove("g", "axis")]);
  assert.equal(trial.review.assembly.dof, 3);
});

test("mate conflict, invalidated geometry, cycles and travel limits identify the offending constraint and preserve the revision", async t => {
  const { start } = await fixture(t);
  const w = await start.edit([box, group("g", pair, [ground("a"), seat])], "mate");
  for (const [ops, code] of [
    [[mate("g", { ...seat, id: "bad", kind: "offset", value: 2 })], "MATE_CONFLICT"],
    [[mate("g", { ...seat, follower: { face: 33 } })], "MATE_DATUM_INVALID"],
    [[mate("g", { ...seat, parent: "a", child: "gone" })], "MATE_MEMBER_MISSING"],
    [[remove("g", "anchor"), mate("g", { id: "loop", kind: "fixed", parent: "b", child: "a" })], "MATE_CYCLE"],
    [[remove("g", "seat"), mate("g", { ...joint, value: 25 })], "JOINT_LIMIT"],
  ]) {
    const issue = (await w.diagnose(ops)).issue;
    assert.equal(issue.code, code);
    assert.ok(issue.mate.mateId || issue.mate.mateIds.length);
    await assert.rejects(w.edit(ops, "invalid"), { code });
  }
  assert.equal((await w.project()).head, w.revision);
  assert.equal((await fit(w)).relation, "contact");
});

test("align and angle use local axes, remaining degrees of freedom include ungrounded members", async t => {
  const { start } = await fixture(t);
  const align = { id: "normal", kind: "align", ...ends, base: z, follower: z };
  const w = await start.edit([box, group("g", pair, [align])], "align");
  assert.equal((await read(w)).dof, 10);
  const trial = await w.trial([mate("g", ground("a")), mate("g", {
    ...ends, id: "slope", kind: "angle", base: x, follower: x, value: 30,
  })]);
  const result = await read(w, trial.runId);
  assert.equal(result.dof, 3);
  close(Math.abs(result.instances[1].placements[0].rotation[2]), 30);
});

test("slider checks include intermediate interference and reference parts on saved and candidate geometry", async t => {
  const { start, invoke, open } = await fixture(t);
  const w = await start.edit([box, group("g", [slot("a", "box", [12, 0, 0]), slot("b", "box")],
    [ground("a"), joint])], "slide");
  const [from, to] = ids(await read(w));
  const range = { mateId: "slide", from: 0, to: 24, intervals: 6 };
  const check = await invoke("cad_motion", { modelFile: w.modelFile, expectedRevision: w.revision, ...range });
  assert.equal(check.conflict, true);
  assert.deepEqual(check.moved, [to]);
  assert.deepEqual(check.samples.map(s => s.relation), [
    "separated", "contact", "interference", "interference", "interference", "contact", "separated",
  ]);
  assert.equal(check.firstConflict.value, 8);
  assert.equal(check.minimum.value, 12);
  close(check.minimum.interferenceVolume, 192);
  const candidate = await w.trial([{ op: "properties", object: "part:" + from, properties: { reference: true } }, pose("g", "slide", 12)]);
  const back = await w.motion({ ...range, from: 24, to: 0, pairs: [{ from, to }] }, candidate.runId);
  assert.equal(back.committed, false);
  assert.equal(back.firstConflict.value, 16);
  assert.equal((await fit(w)).relation, "separated");
  await assert.rejects(w.motion({ ...range, from: -1 }), { code: "JOINT_LIMIT" });
  const next = await w.commit(candidate.runId, "pose");
  await assert.rejects(w.motion(range));
  const again = open(next.revision);
  assert.equal((await fit(again)).relation, "interference");
  assert.equal((await again.motion(range)).conflict, true);
  assert.equal((await fit(await next.undo())).relation, "separated");
});

test("a shared revolute moves each branch around its own axis, carries a fixed child and leaves the other instances still", async t => {
  const { start } = await fixture(t);
  const hinge = { ...ends, id: "hinge", kind: "revolute", base: z, value: 0 };
  const module = group("unit", [slot("a", "box"), slot("b", "box", [16, 0, 0]), slot("c", "box", [28, 0, 0])],
    [ground("a"), hinge, { kind: "fixed", parent: "b", child: "c", id: "attach" }]);
  const w = await start.edit([box, module, group("g", [slot("first", "unit"),
    { ...slot("second", "unit", [90, 0, 0]), rotation: [90, 0, 0] }, slot("wall", "box", [0, 28, 0])],
  [ground("first"), { kind: "fixed", id: "other", child: "second" }, { kind: "fixed", id: "stop", child: "wall" }])], "hinge");
  const assembly = await read(w);
  const parts = ids(assembly);
  const result = await w.motion({ owner: "unit", mateId: "hinge", from: 0, to: 180, intervals: 4 });
  assert.equal(result.unit, "deg");
  assert.equal(result.moved.length, 4);
  assert.equal(result.firstConflict.value, 90);
  assert.deepEqual([result.firstConflict.from, result.firstConflict.to], [parts[2], parts[6]]);
  const posed = await w.edit([pose("unit", "hinge", 90)], "rotate");
  const { design } = await posed.project();
  close(design.parts[2].center[1], 28);
  close(design.parts[5].center[2], 28);
  assert.deepEqual(ids(await read(posed)), parts);
  assert.equal((await read(posed)).dof, 2);
  assert.equal(design.review.assembly.changes.length, 4);
});

test("direct model sliders use absolute distances and the same motion and limit checks", async t => {
  const { start } = await fixture(t);
  const w = await start.build('function build(p,cad){return cad.assembly([0,16].map((d,i)=>({id:String(i),name:String(i),shape:cad.Box(4,4,4).translate(d,0,0)})))}', "pair");
  const next = await w.editRelationships([{ op: "define", relationship: {
    id: "guide", kind: "assembly.slider", endpoints: ["parent", "child"].map((role, i) => ({ role, entity: { kind: "part", id: String(i) } })),
    parameters: { distance: 16, axis: [2, 0, 0], limits: { min: 0, max: 30 } },
  } }], "guide");
  const update = distance => [{ op: "update", id: "guide", values: { distance } }];
  const moved = await next.editRelationships(update(8), "slide");
  const info = await moved.relationships();
  assert.equal(info.dof, 7);
  assert.deepEqual(info.mobility.find(m => m.path[0] === "1").translations, [[1, 0, 0]]);
  close((await moved.project()).design.parts[1].center[0], 8);
  const sweep = await moved.motion({ mateId: "guide", from: 8, to: 0, intervals: 2 });
  assert.deepEqual(sweep.samples.map(s => s.relation), ["separated", "contact", "interference"]);
  await assert.rejects(moved.editRelationships(update(-2), "limit"), { code: "JOINT_LIMIT" });
  assert.equal((await moved.project()).head, moved.revision);
});

test("a fixed branch follows placement parameters after reopen and keeps its joint frame in the parent coordinates", async t => {
  const { start, open } = await fixture(t);
  const moving = { ...slot("a", "box", [{ parameter: "shift" }, 0, 0]), rotation: [0, 0, { parameter: "twist" }] };
  const w = await start.edit([box, set("shift", 4), set("twist", 0), group("g", [
    moving, slot("b", "box", [14, 0, 0]), slot("end", "box", [26, 0, 0])],
  [ground("a"), joint, { kind: "fixed", parent: "b", child: "end", id: "locked" }])], "position");
  const updated = await open(w.revision).edit([set("shift", 11), set("twist", 90), pose("g", "slide", 5)], "move");
  const { design } = await updated.project();
  design.parts.forEach((p, i) => {
    close(p.center[0], 11);
    close(p.center[1], [0, 15, 27][i]);
  });
  const next = await updated.edit([{ op: "rebuild" }], "repeat");
  assert.deepEqual((await next.project()).design.review.assembly.changes, []);
  const face = (await next.geometry("faces")).items.at(-1);
  const trace = await next.trace(face.id);
  assert.equal(trace.occurrence.mobility[0].dof, 0);
  const check = await next.motion({ mateId: "slide", from: 1, to: 5, intervals: 2 });
  close(check.minimum.distance, 3);
});

test("resolved face bindings survive independent edits and require explicit rebinding after replacement", async t => {
  const { start } = await fixture(t);
  const w = await start.edit([box, feature("other", "part.box", { length: 6, width: 4, height: 3 }),
    group("g", pair, [ground("a"), seat])], "flush");
  const separated = await w.edit([{ op: "make_independent", id: "g", member: "b", newId: "local", code: "L" }], "split");
  assert.equal((await fit(separated)).relation, "contact");
  const replace = { op: "replace_member", id: "g", member: "b", ref: "other" };
  const failure = await separated.diagnose([replace]);
  assert.equal(failure.issue.code, "MATE_DATUM_INVALID");
  assert.equal(failure.issue.mate.member, "b");
  assert.equal(failure.issue.mate.role, "follower");
  const trial = await separated.trial([replace, mate("g", seat)]);
  assert.equal((await fit(separated, trial.runId)).relation, "contact");
  assert.equal((await read(separated)).instances[1].ref, "local");
});

test("a nested face locates an outer part and a second angular constraint removes an independent rotation", async t => {
  const { start } = await fixture(t);
  const inner = group("module", [slot("pad", "box", [0, 0, 7])], [ground("pad")]);
  const attached = { ...seat, base: { path: ["pad"], face: 1 } };
  const w = await start.edit([box, inner, group("g", [slot("a", "module"), pair[1]], [ground("a"), attached])], "nested");
  assert.equal((await fit(w)).relation, "contact");
  const saved = await w.edit([{ op: "rebuild" }], "replay");
  close((await saved.project()).design.parts[1].center[2], 11);
  const angular = { ...ends, kind: "angle", follower: z, value: 60 };
  const trial = await saved.trial([remove("g", "seat"), mate("g", { ...angular, base: x, id: "x" }),
    mate("g", { ...angular, base: { ...x, axis: [0, 1, 0] }, id: "y" })]);
  const assembly = await read(saved, trial.runId);
  assert.equal(assembly.dof, 4);
  const { follower } = assembly.mates.find(m => m.id === "x");
  close(follower.axis[0], 0.5);
  close(follower.axis[1], 0.5);
});

test("a tilted bore drives its mating shaft after a drilling edit and resolves all three radial fit states", async t => {
  const { start, open } = await fixture(t);
  const w = await start.edit([set("r", 4.75), set("x", 7),
    feature("block", "part.box", { length: 42, width: 30, height: 8 }),
    feature("hole", "part.drill", { body: "@block", x: { parameter: "x" }, y: 2, diameter: 10 }),
    feature("shaft", "part.cylinder", { radius: { parameter: "r" }, height: 40 }),
    group("g", [{ ...slot("a", "hole"), rotation: [25, 0, 15] }, slot("b", "shaft", [4, 1, 0])], [ground("a")])], "drill");
  const [from, to] = ids(await read(w));
  const faces = (await w.geometry("faces")).items;
  const axis = part => ({ face: faces.filter(i => i.part === part).findIndex(i => i.type === "cylinder") });
  const saved = await w.edit([mate("g", { id: "axis", kind: "coaxial", ...ends, base: axis(from), follower: axis(to) })], "fit");
  close((await fit(saved)).distance, 0.25);
  for (const [r, relation] of [[4.75, "separated"], [5, "contact"], [5.15, "interference"]]) {
    const trial = await saved.trial([set("r", r), set("x", 10)]);
    const result = await fit(saved, trial.runId);
    assert.equal(result.relation, relation);
    close(result.interferenceVolume, Math.PI * 8 * Math.max(0, r*r - 25));
  }
  const next = await saved.edit([set("x", 10)], "move hole");
  const rebuilt = await open(next.revision).edit([{ op: "rebuild" }], "rebuild");
  close((await fit(rebuilt)).distance, 0.25);
});
