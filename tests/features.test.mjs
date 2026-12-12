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
const feature = (id, name, operation) => ({ op: "upsert", id, name, operation });
const widthCheck = { measurement: { kind: "size", axis: "x" }, expected: bind("板宽"), tolerance: 1e-5 };
const outline = { op: "set_sketch", id: "profile", profile: { shape: "rectangle", size: [bind("板宽"), 50] } };
const plate = [
  set("left", { expression: "-(板宽 / 2 - margin)" }), set("right", { expression: "-left" }),
  set("板宽", 80), set("margin", 8), set("t", 6), set("r", 2.5), outline,
  feature("body", "拉伸底板", { op: "extrude", name: "安装底板", profile: { sketch: "profile" }, amount: bind("t") }),
  feature("round", "四角圆角", { op: "fillet", radius: 3, edges: { geomType: "line", parallelTo: [0, 0, 1] } }),
  ...["left", "right"].flatMap(side => [17, -17].map(y =>
    feature(side + y, "安装孔", { op: "cut", tool: { shape: "cylinder", height: 24, radius: bind("r"), center: [bind(side), y, 0] } }))),
];

test("parametric plate rebuilds named sketches, edges and holes across candidates, restart, branch and STEP", { timeout: 120000 }, async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "minicad-features-"));
  let worker = createWorker({ dataDir });
  try {
    const project = await worker.call("create");
    const target = { projectId: project.id, modelFile: "model.smp" };
    const edit = (expectedRevision, operations, options) => worker.call("edit_features", { ...target, expectedRevision, operations,
      summary: "调整安装底板", checks: [widthCheck], ...options });
    const first = await edit(0, plate);
    assert.equal(first.design.validation.passed, true);
    assert.equal(first.design.featureModel.values.right, 32);
    assert.deepEqual(first.design.featureModel.features[0].dependencies.sketches, ["profile"]);
    assert.deepEqual(first.design.featureModel.sketches[0].parameters, ["板宽"]);
    assert.deepEqual(first.design.featureModel.features[1].dependencies.input, "body");
    assert.deepEqual(first.parameterPanelRecipes, ["featureOperations"]);
    const trial = await edit(1, [set("板宽", 100)], { commit: false });
    assert.equal(trial.validation.passed, true);
    const next = await worker.call("read_features", { ...target, runId: trial.runId });
    assert.equal(next.featureModel.values.left, -42);
    assert.equal((await worker.call("read_features", target)).featureModel.values.left, -32);
    await worker.dispose();
    worker = createWorker({ dataDir });
    const result = await worker.call("commit", { ...target, expectedRevision: 1, runId: trial.runId });
    assert.deepEqual(result.design.featureModel, next.featureModel);
    const changed = await edit(2, [set("r", 3)]);
    assert.deepEqual(changed.diagnostics.featureChanges.rebuiltFeatureIds, ["left17", "left-17", "right17", "right-17"]);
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
    const branch = await edit(1, [{ op: "remove_feature", id: "round" }, set("t", 7)]);
    assert.equal(branch.head, 4);
    near(branch.design.metrics.volume, (80 * 50 - Math.PI * 25) * 7);
    assert.equal((await worker.call("read_features", { ...target, revision: 3 })).featureModel.values.r, 3);
    const before = await readFile(join(project.directory, "model.smp"));
    await assert.rejects(edit(4, [{ op: "remove_parameter", id: "margin" }]), { code: "PARAMETER_MISSING" });
    await assert.rejects(edit(4, [set("margin", { expression: "right + 1" })]), { code: "PARAMETER_CYCLE" });
    await assert.rejects(edit(4, [{ op: "remove_sketch", id: "profile" }]), e => e.details.featureId === "body");
    await assert.rejects(edit(4, [set("t", { expression: "1 / (2 - 2)" })]), { code: "INVALID_EXPRESSION" });
    await assert.rejects(edit(4, [set("r", -2)]), e => e.details.featureId === "left17");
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
    const edit = (expectedRevision, operations) => worker.call("edit_features", { ...target, expectedRevision, operations });
    const hole = (id, x, r) => feature(id, "定位孔", { op: "cut", tool: { shape: "cylinder", center: [x, 0, 0], radius: r, height: 10 } });
    const first = await edit(0, [
      feature("plate", "底板", { op: "box", size: [70, 40, 6], name: "定位板" }),
      hole("left", -20, 2),
    ]);
    const second = await edit(1, [hole("right", 20, 4)]);
    assert.deepEqual(second.diagnostics.featureChanges.rebuiltFeatureIds, ["right"]);
    const inserted = await edit(2, [{ ...hole("middle", 0, 3), before: "right" }]);
    assert.deepEqual(inserted.diagnostics.featureChanges.rebuiltFeatureIds, ["middle", "right"]);
    near(inserted.design.metrics.volume, (2800 - Math.PI * 29) * 6);
    const replaced = await edit(3, [hole("left", -20, 5)]);
    assert.deepEqual(replaced.diagnostics.featureChanges.rebuiltFeatureIds, ["left", "middle", "right"]);
    near(replaced.design.metrics.volume, (2800 - Math.PI * 50) * 6);
    await rm(join(project.directory, first.revisions[0].folder, "features/0.smp"));
    const rebuilt = await edit(4, [hole("left", -20, 2)]);
    assert.deepEqual(rebuilt.diagnostics.featureChanges.rebuiltFeatureIds, ["plate", "left", "middle", "right"]);
    near(rebuilt.design.metrics.volume, inserted.design.metrics.volume);
    const trial = await worker.call("edit_features", { ...target, expectedRevision: 5, commit: false,
      operations: [{ op: "remove_feature", id: "middle" }] });
    await edit(5, [hole("right", 20, 3)]);
    await assert.rejects(worker.call("commit", { ...target, expectedRevision: 5, runId: trial.runId }), { code: "REVISION_CONFLICT" });
    assert.equal((await worker.call("read_features", target)).featureModel.features.length, 4);
  } finally { await worker.dispose(); await rm(dataDir, { recursive: true, force: true }); }
});

test("features on a direct model keep the original base and support repeated checked panel adjustments", { timeout: 120000 }, async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "minicad-feature-panel-"));
  const worker = createWorker({ dataDir });
  try {
    const project = await worker.call("create");
    const target = { projectId: project.id, modelFile: "model.smp" };
    await worker.call("edit", { ...target, expectedRevision: 0, operations: [{ op: "box", name: "底板", size: [60, 40, 6] }] });
    const added = await worker.call("edit_features", { ...target, expectedRevision: 1, operations: [
      set("radius", 3), feature("bore", "中心孔", { op: "cylinder", mode: "cut", radius: bind("radius"), height: 12 }),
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
