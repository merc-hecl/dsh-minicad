import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as cad from "@classcad/smlibwasm";
import { unzipSync } from "fflate";
import { createWorker } from "../src/host/worker.js";

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-5, actual + " != " + expected);
const bind = parameter => ({ parameter });
const set = (id, value) => ({ op: "set_parameter", id, value });
const feature = (id, name, command, inputs) => ({ op: "upsert", id, name, command, inputs });
const widthCheck = { measurement: { kind: "size", axis: "x" }, expected: bind("板宽"), tolerance: 1e-5 };
const outline = feature("profile", "板轮廓", "sketch.rectangle", { width: bind("板宽"), height: 50 });
const plate = [
  set("left", { expression: "-(板宽 / 2 - margin)" }), set("right", { expression: "-left" }),
  set("板宽", 80), set("margin", 8), set("t", 6), set("r", 2.5), outline,
  feature("body", "拉伸底板", "part.extrude", { profile: "@profile", height: bind("t") }),
  feature("round", "四角圆角", "part.fillet", { body: "@body", radius: 3, edges: { ref: "body", kind: "edges", selector: { geomType: "line", parallelTo: [0, 0, 1] } } }),
  feature("drill", "钻头", "part.cylinder", { radius: bind("r"), height: 24 }),
  feature("tools", "孔位", "part.locations", { body: "@drill", points: ["left", "right"].flatMap(side => [17, -17].map(y => [bind(side), y, 0])) }),
  feature("holes", "安装孔", "part.cut", { body: "@round", tool: "@tools" }),
];

test("parametric plate rebuilds named sketches, edges and holes across candidates, restart, branch and STEP", { timeout: 120000 }, async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "minicad-features-"));
  let worker = createWorker({ dataDir });
  try {
    const project = await worker.call("create");
    const target = { projectId: project.id, modelFile: "model.smp" };
    const edit = (expectedRevision, operations, options) => worker.call("execute", { ...target, expectedRevision, operations,
      summary: "调整安装底板", checks: [widthCheck], ...options });
    const first = await edit(0, plate);
    assert.equal(first.design.validation.passed, true);
    assert.equal(first.design.featureModel.values.right, 32);
    assert.deepEqual(first.design.featureModel.features[1].dependencies.features, ["profile"]);
    assert.deepEqual(first.design.featureModel.features[0].dependencies.parameters, ["板宽"]);
    assert.deepEqual(first.design.featureModel.features[2].dependencies.features, ["body"]);
    assert.deepEqual(first.parameterPanelRecipes, ["featureOperations"]);
    const trial = await edit(1, [set("板宽", 100)], { commit: false });
    assert.equal(trial.validation.passed, true);
    const next = await worker.call("document", { ...target, runId: trial.runId });
    assert.equal(next.featureModel.values.left, -42);
    assert.equal((await worker.call("document", target)).featureModel.values.left, -32);
    await worker.dispose();
    worker = createWorker({ dataDir });
    const result = await worker.call("commit", { ...target, expectedRevision: 1, runId: trial.runId });
    assert.deepEqual(result.design.featureModel, next.featureModel);
    const changed = await edit(2, [set("r", 3)]);
    assert.deepEqual(changed.diagnostics.featureChanges.rebuiltFeatureIds, ["drill", "tools", "holes"]);
    const holes = (await worker.call("query", { ...target, expectedRevision: 3, kind: "holes" })).items;
    assert.equal(holes.length, 4);
    for (const { hole } of holes) {
      near(Math.abs(hole.center[0]), 42);
      near(Math.abs(hole.center[1]), 17);
      near(hole.diameter, 6);
      assert.equal(hole.through, true);
    }
    const exported = await worker.call("export", { ...target, revision: 3, format: "step" });
    const solid = cad.fromStep(await readFile(exported.path, "utf8"));
    try {
      assert.ok(solid.isValid());
      near(solid.volume, (100 * 50 - (4 - Math.PI) * 9 - 4 * Math.PI * 9) * 6);
    } finally { solid.dispose(); }
    const restored = await worker.call("restore", { ...target, expectedRevision: 3, revision: 1 });
    assert.deepEqual(restored.design.featureModel, first.design.featureModel);
    const branch = await edit(1, [{ op: "remove_feature", id: "round" }, feature("holes", "安装孔", "part.cut", { body: "@body", tool: "@tools" }), set("t", 7)]);
    assert.equal(branch.head, 4);
    near(branch.design.metrics.volume, (80 * 50 - Math.PI * 25) * 7);
    assert.equal((await worker.call("document", { ...target, revision: 3 })).featureModel.values.r, 3);
    const before = await readFile(join(project.directory, "model.smp"));
    await assert.rejects(edit(4, [{ op: "remove_parameter", id: "margin" }]), { code: "PARAMETER_MISSING" });
    await assert.rejects(edit(4, [set("margin", { expression: "right + 1" })]), { code: "PARAMETER_CYCLE" });
    await assert.rejects(edit(4, [{ op: "remove_feature", id: "profile" }]), e => e.details.featureId === "body");
    await assert.rejects(edit(4, [set("t", { expression: "1 / (2 - 2)" })]), { code: "INVALID_EXPRESSION" });
    await assert.rejects(edit(4, [set("r", -2)]), e => e.details.featureId === "drill");
    await assert.rejects(edit(4, [set("t", 9)], { checks: [{ measurement: { kind: "size", axis: "z" }, expected: 7 }] }));
    await assert.rejects(edit(3, [set("r", 1)]), { code: "REVISION_CONFLICT" });
    assert.deepEqual(await readFile(join(project.directory, "model.smp")), before);
    assert.deepEqual((await worker.call("get", target)).design.featureModel, branch.design.featureModel);
  } finally { await worker.dispose(); await rm(dataDir, { recursive: true, force: true }); }
});

test("a feature inserted before a later operation reuses the correct older snapshot and can rebuild without caches", { timeout: 120000 }, async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "minicad-feature-history-"));
  const worker = createWorker({ dataDir });
  try {
    const project = await worker.call("create");
    const target = { projectId: project.id, modelFile: "model.smp" };
    const edit = (expectedRevision, operations) => worker.call("execute", { ...target, expectedRevision, operations });
    const cylinder = (id, radius) => feature(id, id, "part.cylinder", { radius, height: 12 });
    const cut = (tool, body) => feature("cut", "孔", "part.cut", { tool, body });
    await edit(0, [
      feature("plate", "底板", "part.box", { length: 70, width: 40, height: 6 }),
      cylinder("left", 2), cut("@left", "@plate"),
    ]);
    const second = await edit(1, [cylinder("right", 4)]);
    assert.deepEqual(second.diagnostics.featureChanges.rebuiltFeatureIds, ["right"]);
    const inserted = await edit(2, [{ ...cylinder("middle", 3), before: "cut" }, cut("@middle", "@plate"), { op: "activate", id: "cut" }]);
    assert.deepEqual(inserted.diagnostics.featureChanges.rebuiltFeatureIds, ["middle", "cut"]);
    near(inserted.design.metrics.volume, (2800 - Math.PI * 9) * 6);
    const replaced = await edit(3, [cylinder("left", 5)]);
    assert.deepEqual(replaced.diagnostics.featureChanges.rebuiltFeatureIds, ["left"]);
    near(replaced.design.metrics.volume, inserted.design.metrics.volume);
    await rm(join(project.directory, replaced.revisions.find(item => item.revision === 4).folder, "features/cache"), { recursive: true });
    const rebuilt = await edit(4, [cylinder("left", 2)]);
    assert.deepEqual(rebuilt.diagnostics.featureChanges.rebuiltFeatureIds, ["plate", "left", "middle", "cut", "right"]);
    near(rebuilt.design.metrics.volume, inserted.design.metrics.volume);
    const trial = await worker.call("execute", { ...target, expectedRevision: 5, commit: false,
      operations: [{ op: "remove_feature", id: "left" }] });
    const suppressed = await edit(5, [{ op: "suppress", id: "middle", suppressed: true }]);
    assert.deepEqual(suppressed.design.featureModel.features.find(item => item.id === "cut").blockedBy, ["middle"]);
    await assert.rejects(worker.call("commit", { ...target, expectedRevision: 5, runId: trial.runId }), { code: "REVISION_CONFLICT" });
    await assert.rejects(edit(6, [{ op: "move", id: "plate", before: "right" }]), e => e.details.featureId === "cut");
    const restored = await edit(6, [{ op: "suppress", id: "middle", suppressed: false }]);
    near(restored.design.metrics.volume, inserted.design.metrics.volume);
    assert.equal((await worker.call("document", target)).featureModel.features.length, 5);
  } finally { await worker.dispose(); await rm(dataDir, { recursive: true, force: true }); }
});

test("features on a direct model keep the original base and support repeated checked panel adjustments", { timeout: 120000 }, async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "minicad-feature-panel-"));
  const worker = createWorker({ dataDir });
  try {
    const project = await worker.call("create");
    const target = { projectId: project.id, modelFile: "model.smp" };
    await worker.call("edit", { ...target, expectedRevision: 0, operations: [{ op: "box", name: "底板", size: [60, 40, 6] }] });
    const added = await worker.call("execute", { ...target, expectedRevision: 1, operations: [
      set("radius", 3), feature("tool", "孔刀具", "part.cylinder", { radius: bind("radius"), height: 12 }),
      feature("bore", "中心孔", "part.cut", { body: "@base", tool: "@tool" }),
    ] });
    assert.equal(added.design.featureModel.baseRevision, 1);
    const label = { zh: "半径", en: "Radius" };
    const panel = { title: label, fields: [{ key: "size", type: "number", label, value: 3, min: 1, max: 10 }],
      featureOperations: [set("radius", bind("size"))],
      checks: [{ measurement: { kind: "count", entityKind: "holes" }, expected: 1 }] };
    await assert.rejects(worker.call("publish_panel", { ...target, expectedRevision: 2,
      panel: { ...panel, featureOperations: [set("unused", bind("size"))] } }), /Panel defaults/);
    const published = await worker.call("publish_panel", { ...target, expectedRevision: 2, panel });
    const params = { ...target, expectedRevision: 2, panelId: published.parameterPanel.id, values: { size: 5 } };
    assert.ok((await worker.call("preview_panel", params)).preview);
    assert.equal((await worker.call("get", target)).design.featureModel.values.radius, 3);
    const larger = await worker.call("apply_panel", params);
    near(larger.design.metrics.volume, (2400 - Math.PI * 25) * 6);
    const smaller = await worker.call("apply_panel", { ...params, expectedRevision: 3, values: { size: 2 } });
    near(smaller.design.metrics.volume, (2400 - Math.PI * 4) * 6);
    assert.equal(smaller.design.featureModel.values.radius, 2);
    const bundle = await worker.call("export", { ...target, revision: 4, format: "zip" });
    const files = unzipSync(await readFile(bundle.path));
    assert.deepEqual(JSON.parse(Buffer.from(files["state.json"])).featureModel, smaller.design.featureModel);
    const base = cad.fromFile(files["features/base/model.smp"], "model.smp");
    try { near(base.volume, 14400); } finally { base.dispose(); }
    const original = await worker.call("restore", { ...target, expectedRevision: 4, revision: 1 });
    assert.equal(original.design.featureModel, undefined);
    near(original.design.metrics.volume, 14400);
  } finally { await worker.dispose(); await rm(dataDir, { recursive: true, force: true }); }
});
