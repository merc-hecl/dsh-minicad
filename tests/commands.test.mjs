import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/kernel/store.js";

const feature = (id, command, inputs) => ({ op: "upsert", id, name: id, command, inputs });
const box = (id, length, width, height) => feature(id, "part.box", { length, width, height });
const line = (id, start, end) => feature(id, "curve.line", { start, end });
const move = (id, body, by) => feature(id, "part.translate", { body, by });
const circle = (id, radius) => feature(id, "sketch.circle", { radius });
const rect = (id, width, height) => feature(id, "sketch.rectangle", { width, height });
const edges = (ref, selector) => ({ ref, kind: "edges", selector });
const faces = (ref, selector) => ({ ref, kind: "faces", selector });
const face = (ref, position) => faces(ref, { position });
const a = "@block", b = "@cylinder", h = "@drilled", z = edges("block", { parallelTo: [0, 0, 1] });
const e = { ...z, pick: 0 }, top = face("block", "top"), sides = faces("block", ["front", "back", "left", "right"].map(position => ({ position })));
const r = "@rectangle", c = "@circle", u = "@shifted", p = [0, 0], q = [20, 0], pts = [p, [5, 6], [12, 2], [15, 4], q];
const sheet = "@sheet", sections = ["@arc0", "@arc10", "@arc20"], bar = "@bar", joined = "@joined";
const grid = Array.from({ length: 6 }, (_, i) => Array.from({ length: 6 }, (_, j) => [i * 4, j * 4, 2 * Math.sin(i) * Math.sin(j)]));
const base = [
  box("block", 60, 50, 40), feature("cylinder", "part.cylinder", { radius: 10, height: 60 }),
  feature("drilled", "part.cut", { body: a, tool: b }), feature("rounded", "part.fillet", { body: a, edges: z, radius: 4 }),
  feature("post", "part.cylinder", { radius: 7, height: 15 }), move("boss", "@post", [0, 0, 25]),
  feature("joined", "part.fuse", { body: a, tool: "@boss" }), move("remote", b, [55, 0, 0]),
  rect("rectangle", 32, 24), circle("circle", 8), circle("large", 9), move("shifted", "@large", [12, 0, 0]),
  rect("small", 4, 12), feature("upright", "sketch.onPlane", { profile: "@small", plane: "XZ" }), move("lathe", "@upright", [14, 0, 0]),
  feature("oval", "sketch.ellipse", { rx: 16, ry: 12 }), circle("cap", 5), move("upper", "@cap", [0, 0, 15]),
  circle("rod", 2), circle("thin", 1), line("vertical", [0, 0, 0], [0, 0, 15]),
  feature("spring", "curve.helix", { pitch: 8, height: 24, radius: 16 }),
  line("lower", [-60, -60, 1], [60, -60, -1]), line("higher", [-60, 60, -1], [60, 60, 1]),
  feature("divider", "surface.ruled", { first: "@lower", second: "@higher" }),
  feature("ring", "curve.centerArc", { center: [0, 0, 30], radius: 8, startAngle: 0, angle: 360 }),
  feature("textPath", "curve.centerArc", { center: p, radius: 40, startAngle: 0, angle: 160 }),
  feature("wire", "curve.polyline", { points: [p, q, [20, 8]] }),
  ...["rectangle", "circle"].map(ref => feature(ref + "Wire", "sketch.boundary", { face: faces(ref) })),
  rect("window", 30, 16), feature("ellipse", "sketch.ellipse", { rx: 14, ry: 12 }),
  feature("crop", "sketch.intersection", { profile: "@window", tool: "@ellipse" }),
  feature("arc", "curve.threePointArc", { start: p, through: [10, 5], end: q }),
  feature("spline", "curve.spline", { points: pts }), line("cross", [10, -2], [10, 8]),
  ...[0, 10, 20].flatMap(t => [line("x" + t, [0, t, 0], [20, t, 0]), line("y" + t, [t, 0, 0], [t, 20, 0]),
    feature("arc" + t, "curve.threePointArc", { start: [0, t, 0], through: [10, t, 5], end: [20, t, 0] })]),
  feature("sheet", "surface.ruled", { first: "@x0", second: "@x20" }), move("other", sheet, [0, 30, 4]),
  line("front", [0, 8, -8], [20, 8, -8]), line("back", [0, 8, 8], [20, 8, 8]),
  feature("wall", "surface.ruled", { first: "@front", second: "@back" }),
  feature("meridian", "curve.spline", { points: [[6, 0, 0], [8, 0, 5], [6, 0, 12]] }),
  line("segment", [-1, 0], [1, 0]), feature("helix", "curve.helix", { pitch: 6, height: 18, radius: 10 }),
  box("plate", 80, 50, 2), line("bend", [-40, 0, 1], [40, 0, 1]), line("partial", [-10, 0, 1], [10, 0, 1]),
  feature("folded", "sheetmetal.fold", { body: "@plate", line: "@bend", angle: 90, radius: 3 }),
  box("slit", 2, 34, 4), move("left", "@slit", [-11, 13, 0]), move("right", "@slit", [11, 13, 0]),
  feature("tab", "part.cut", { body: "@plate", tool: ["@left", "@right"] }),
  box("bar", 6, 4, 40), box("strip", 40, 8, 2),
  feature("sector", "part.annularSector", { innerRadius: 42, outerRadius: 44, height: 10, angle: 60 }),
  line("project", [-8, 0, 50], [8, 0, 50]), feature("ball", "part.sphere", { radius: 10 }),
  feature("section", "part.section", { body: h, plane: "XY" }),
  box("smallBlock", 10, 8, 6), box("notch", 5, 12, 3), move("tool", "@notch", [4, 0, 0]),
  ...["smallBlock", "tool", "ball"].map(ref => feature(ref + "Mesh", "files.tessellate", { body: "@" + ref, tolerance: 0.15 })),
];

const examples = [
  ["part.box", { length: 10, width: 8, height: 6 }],
  ["part.cylinder", { radius: 5, height: 12 }],
  ["part.cone", { bottomRadius: 8, topRadius: 4, height: 10 }],
  ["part.sphere", { radius: 8 }],
  ["part.torus", { majorRadius: 10, minorRadius: 2 }],
  ["part.wedge", { length: 16, width: 10, height: 8, topLength: 5 }],
  ["part.sector", { radius: 10, height: 6, angle: 270 }],
  ["part.annularSector", { innerRadius: 6, outerRadius: 10, height: 5, angle: 120 }],
  ["part.pyramid", { length: 20, width: 10, height: 12 }],
  ["part.fuse", { body: a, tool: b }],
  ["part.cut", { body: a, tool: b }],
  ["part.intersect", { body: a, tool: b }],
  ["part.merge", { bodies: [a, b] }],
  ["part.extrude", { profile: r, height: 10 }],
  ["part.tapered", { profile: r, height: 10, taper: 12 }],
  ["part.taperedRound", { profile: r, height: 10, taper: -12 }],
  ["part.revolve", { profile: "@lathe", axis: "Z", angle: 270 }],
  ["part.swing", { profile: "@lathe", outline: "@oval" }],
  ["part.loft", { sections: [c, "@upper"] }],
  ["part.sweep", { profile: "@rod", path: "@vertical" }],
  ["part.helixSweep", { profile: "@thin", path: "@spring" }],
  ["part.fillet", { body: a, edges: z, radius: 3 }],
  ["part.variableFillet", { body: a, edges: e, start: 2, end: 5 }],
  ["part.radiusLaw", { body: a, edges: e, law: [[0, 2], [0.5, 9], [1, 2]] }],
  ["part.setback", { body: a, edges: edges("block"), radius: 4, setback: 16 }],
  ["part.g2Fillet", { body: a, edges: e, radius: 3 }],
  ["part.chamfer", { body: a, edges: z, distance: 2 }],
  ["part.chamferLengths", { body: a, edges: e, distance: 12, length2: 4, reference: face("block", "right") }],
  ["part.chamferAngle", { body: a, edges: e, distance: 10, angle: 30, reference: face("block", "right") }],
  ["part.chamferCircles", { body: h, edges: edges("drilled", { geomType: "circle" }), distance: 2 }],
  ["part.shell", { body: a, thickness: -2, openings: top }],
  ["part.shellWalls", { body: a, thickness: -2, openings: top, walls: face("block", "bottom"), wallThickness: 12 }],
  ["part.offset", { body: a, distance: 2 }],
  ["part.roundOffset", { body: a, distance: 2 }],
  ["part.draft", { body: a, faces: sides, angle: 8, plane: "XY" }],
  ["part.mirror", { body: joined, plane: "XY" }],
  ["part.split", { body: a, plane: "XY" }],
  ["part.splitSheet", { body: a, sheet: "@divider" }],
  ["part.imprint", { body: a, curves: "@ring", direction: [0, 0, -1] }],
  ["part.section", { body: h, plane: "XY" }],
  ["part.moveFaces", { body: a, faces: top, by: [0, 0, 3] }],
  ["part.offsetFaces", { body: a, faces: top, distance: 2 }],
  ["part.hole", { radius: 3, depth: 20 }],
  ["part.counterbore", { radius: 3, boreRadius: 5, boreDepth: 2, depth: 12 }],
  ["part.countersink", { radius: 3, sinkRadius: 5, depth: 12, angle: 90 }],
  ["part.locations", { body: b, points: [[0, 0, 0], [25, 0, 0]] }],
  ["part.grid", { body: b, xSpacing: 25, ySpacing: 30, xCount: 3, yCount: 2 }],
  ["part.polar", { body: b, radius: 35, count: 6 }],
  ["part.hex", { body: b, spacing: 25, xCount: 3, yCount: 2 }],
  ["part.translate", { body: a, by: [3, 4, 5] }],
  ["part.rotate", { body: a, axis: "Z", angle: 30 }],
  ["part.scale", { body: a, factor: 2 }],
  ["sketch.profile", { points: [p, [10, 0], [5, 8]] }],
  ["sketch.profileMirror", { points: [p, [8, 0]], radius: 4, angle: 90, ends: [[12, 10], [0, 10]], axis: "Y" }],
  ["sketch.rectangle", { width: 24, height: 18 }],
  ["sketch.roundedRectangle", { width: 24, height: 18, radius: 3 }],
  ["sketch.circle", { radius: 5 }],
  ["sketch.ellipse", { rx: 12, ry: 8 }],
  ["sketch.polygon", { points: [p, [12, 0], [10, 8], [0, 8]] }],
  ["sketch.regularPolygon", { radius: 12, sides: 6 }],
  ["sketch.triangle", { width: 12, height: 10 }],
  ["sketch.trapezoid", { width: 60, height: 20, angle: 60, fillet: 4 }],
  ["sketch.slot", { length: 20, width: 6 }],
  ["sketch.arcSlot", { radius: 12, width: 4, angle: 120 }],
  ["sketch.text", { text: "CAD", size: 10 }],
  ["sketch.textPath", { text: "CAD", size: 6, path: "@textPath" }],
  ["sketch.hull", { profiles: [c, u], points: [[15, 20]] }],
  ["sketch.stroke", { path: "@wire", width: 3 }],
  ["sketch.makeFace", { outer: "@rectangleWire", holes: "@circleWire" }],
  ["sketch.union", { profile: r, tool: u }],
  ["sketch.difference", { profile: r, tool: u }],
  ["sketch.intersection", { profile: r, tool: u }],
  ["sketch.xor", { profile: r, tool: u }],
  ["sketch.offset", { profile: r, distance: 2 }],
  ["sketch.fillet", { profile: r, radius: 3 }],
  ["sketch.chamfer", { profile: r, distance: 2 }],
  ["sketch.filletEllipse", { profile: "@crop", radius: 1 }],
  ["sketch.mirror", { profile: u, axis: "Y" }],
  ["sketch.onFace", { profile: r, face: top }],
  ["curve.line", { start: p, end: q }],
  ["curve.polarLine", { start: p, length: 20, angle: 30 }],
  ["curve.polyline", { points: pts }],
  ["curve.filletPolyline", { points: pts, radius: 1 }],
  ["curve.centerArc", { center: p, radius: 10, startAngle: 25, angle: 105 }],
  ["curve.threePointArc", { start: p, through: [10, 5], end: q }],
  ["curve.radiusArc", { start: p, end: q, radius: 14 }],
  ["curve.sagittaArc", { start: p, end: q, sagitta: 4 }],
  ["curve.tangentArc", { start: p, end: q, tangent: [1, 1] }],
  ["curve.ellipticalArc", { center: p, rx: 12, ry: 8, startAngle: 0, endAngle: 150 }],
  ["curve.spline", { points: pts }],
  ["curve.splineTangents", { points: pts, tangents: [[1, 0], [1, 0]] }],
  ["curve.bezier", { points: pts }],
  ["curve.helix", { pitch: 6, height: 18, radius: 10 }],
  ["curve.conicalHelix", { pitch: 6, height: 18, radius: 10, endRadius: 8 }],
  ["curve.makeCompatible", { edges: ["@spline", "@arc"] }],
  ["curve.removeKnots", { edge: "@spline" }],
  ["curve.fitCurve", { points: pts, tolerance: 1.5 }],
  ["curve.through", { edge: "@spline", point: [10, 4] }],
  ["curve.match", { edge: "@spline", end: [22, 1], endTangent: [1, 0] }],
  ["curve.wireFillet", { wire: "@wire", radius: 2 }],
  ["curve.wireOffset", { wire: "@wire", distance: 1 }],
  ["curve.toArcs", { edge: "@spline", tolerance: 0.3 }],
  ["curve.intersections", { edge: "@arc", other: "@cross" }],
  ["surface.surface", { grid }],
  ["surface.controlPoints", { grid }],
  ["surface.cloud", { points: grid.flat() }],
  ["surface.ruled", { first: "@x0", second: "@x20" }],
  ["surface.network", { u: ["@x0", "@x10", "@x20"], v: ["@y0", "@y10", "@y20"] }],
  ["surface.toNurbs", { body: h }],
  ["surface.offsetSheet", { sheet, distance: 2 }],
  ["surface.trim", { sheet, path: "@y10", keep: [3, 4, 0] }],
  ["surface.push", { body: a, face: top, point: [0, 0, 20], distance: 9 }],
  ["surface.surfaceFillet", { first: sheet, second: "@wall", radius: 2 }],
  ["surface.bridge", { first: edges("sheet", { position: "back" }), second: edges("other", { position: "front" }) }],
  ["surface.fill", { edges: edges("sheet") }],
  ["surface.extrudedCurve", { path: "@arc", height: 8, direction: [0, 0, 1] }],
  ["surface.revolvedCurve", { path: "@meridian", axis: "Z", angle: 360 }],
  ["surface.loftedCurves", { sections }],
  ["surface.loftRails", { sections, rails: ["@y0", "@y20"] }],
  ["surface.sweepRails", { profile: "@arc0", path: "@y0", rail: "@y20" }],
  ["surface.sweptCurve", { profile: "@segment", path: "@helix" }],
  ["surface.stitch", { sheets: faces("block") }],
  ["surface.thicken", { sheet, thickness: 2 }],
  ["surface.thickenBoth", { sheet, thickness: 2 }],
  ["sheetmetal.fold", { body: "@plate", line: "@bend", angle: 90, radius: 3 }],
  ["sheetmetal.flange", { body: "@plate", edge: edges("plate", { parallelTo: [1, 0, 0], position: "front", nearest: [0, -25, 1] }), length: 22, radius: 3 }],
  ["sheetmetal.tab", { body: "@tab", line: "@partial", angle: 90, radius: 3 }],
  ["sheetmetal.bends", { body: "@folded" }],
  ["sheetmetal.unfold", { body: "@folded" }],
  ["sheetmetal.flatPattern", { body: "@folded" }],
  ["sheetmetal.bendAllowance", { angle: 90, radius: 3, thickness: 2, kFactor: 0.4 }],
  ["sheetmetal.bendDeduction", { angle: 90, radius: 3, thickness: 2, kFactor: 0.4 }],
  ["sheetmetal.developedLength", { lengths: [24, 40, 24], radius: 3, thickness: 2, kFactor: 0.4 }],
  ["deform.twist", { body: bar, angle: 90 }],
  ["deform.twistRange", { body: bar, angle: 180, start: -12, end: 12 }],
  ["deform.taper", { body: bar, factor: 0.5 }],
  ["deform.bend", { body: "@strip", angle: 90, radius: 18 }],
  ["deform.unroll", { body: "@sector", radius: 43 }],
  ["deform.lattice", { body: bar, count: 3, index: [2, 2, 2], by: [2, 1, 0] }],
  ["select.top", { body: a }],
  ["select.nearest", { body: a, point: [30, 25, 0] }],
  ["select.at", { body: a, point: [30, 25, 0] }],
  ["select.hitBy", { body: a, point: [0, 0, 80], direction: [0, 0, -1] }],
  ["select.parallelTo", { body: a, axis: "Z" }],
  ["select.concave", { body: joined }],
  ["select.circles", { body: h }],
  ["select.cylinders", { body: h }],
  ["select.facingUp", { body: h, axis: "Z" }],
  ["select.facing", { body: h, direction: [0, -1, 0] }],
  ["select.fillets", { body: "@rounded" }],
  ["select.largest", { body: h }],
  ["select.groupBy", { body: h, index: 0 }],
  ["select.neighbors", { face: top }],
  ["select.chain", { body: h }],
  ["select.new", { body: h, sources: a }],
  ["select.derivedFrom", { body: h, source: b }],
  ["select.joining", { body: joined, first: a, second: "@boss" }],
  ["select.colored", { body: a, faces: top, color: "#0088cc" }],
  ["measure.volume", { body: h }],
  ["measure.area", { body: h }],
  ["measure.center", { body: h }],
  ["measure.massProperties", { body: h }],
  ["measure.bbox", { body: h }],
  ["measure.radius", { edge: { ...edges("drilled", { geomType: "circle" }), pick: 0 } }],
  ["measure.distanceTo", { first: a, second: "@remote" }],
  ["measure.closestPoint", { body: a, point: [50, 0, 0] }],
  ["measure.closestPoints", { first: a, second: "@remote" }],
  ["measure.raycast", { body: a, point: [0, 0, 80], direction: [0, 0, -1] }],
  ["measure.intersectionCurves", { first: a, second: b }],
  ["measure.silhouette", { body: h, axis: "Z" }],
  ["measure.project", { body: a, path: "@project", direction: [0, 0, -1] }],
  ["measure.outline", { body: h, plane: "XY" }],
  ["measure.slices", { body: a, step: 6 }],
  ["mold.fillets", { body: "@rounded" }],
  ["mold.removeFillets", { body: "@rounded" }],
  ["mold.removeHole", { body: h, faces: faces("drilled", { geomType: "cylinder" }) }],
  ["mold.removeBoss", { body: joined, faces: [faces("joined", { geomType: "cylinder" }), face("joined", "top")] }],
  ["mold.noDraft", { body: a, axis: "Z" }],
  ["mold.addDraft", { body: a, faces: sides, angle: 5, plane: "XY" }],
  ["mold.undercut", { body: a, axis: "Z" }],
  ["mold.partingLine", { body: "@ball", axis: "Z" }],
  ["picture.render", { body: h }],
  ["picture.lines", { body: h }],
  ["picture.drawing", { body: h }],
  ["picture.drawingThird", { body: h }],
  ["picture.sheet", { body: h }],
  ["picture.show", { body: h }],
  ["picture.section", { body: h, plane: "XZ" }],
  ["picture.xray", { body: h }],
  ["picture.highlight", { body: h, faces: face("drilled", "top") }],
  ["picture.highlightAt", { body: h, point: [20, 10, 20] }],
  ["picture.markers", { body: h, point: [18, 10, 20], label: "A" }],
  ["picture.annotate", { body: h }],
  ["picture.zebra", { body: h, stripes: 6 }],
  ["picture.curvature", { body: h }],
  ["picture.diff", { first: h, second: a }],
  ["files.stepExport", { bodies: [a, b] }],
  ["files.stepImport", { file: "files.stepExport" }],
  ["files.save", { body: h }],
  ["files.brep", { bodies: [a, b] }],
  ["files.load", { file: "files.save" }],
  ["files.usdExport", { bodies: [a, b] }],
  ["files.usdImport", { file: "files.usdExport" }],
  ["files.dxfExport", { profile: "@section" }],
  ["files.dxfImport", { file: "files.dxfExport" }],
  ["files.views", { body: h }],
  ["files.stl", { body: h }],
  ["files.stlImport", { file: "files.stl" }],
  ["files.gltf", { bodies: [a, b] }],
  ["files.obj", { bodies: [a, b] }],
  ["files.tessellate", { body: h }],
  ["files.meshBoolean", { body: "@smallBlockMesh", tool: "@toolMesh" }],
  ["files.decimate", { body: "@ballMesh", fraction: 0.98 }],
];

test("the 213 catalog examples execute through the shared document and file pipeline", { timeout: 180000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "cad-commands-"));
  const store = new Store(directory);
  try {
    const project = await store.dispatch("create");
    const target = { projectId: project.id, modelFile: project.modelFile };
    const catalog = await store.dispatch("commands", { details: true });
    const ids = catalog.filter(item => item.example).map(item => item.id);
    assert.deepEqual(ids, examples.map(([command]) => command));
    assert.equal(new Set(ids).size, 213);
    const operations = [...base], requests = [], imports = [];
    for (const [command, inputs] of examples) {
      const spec = catalog.find(item => item.id === command);
      if (spec.mode !== "feature") requests.push({ command, inputs });
      else if (inputs.file) imports.push(feature(command, command, inputs));
      else operations.push(feature(command, command, inputs));
    }
    const execute = (expectedRevision, args) => store.dispatch("execute", { ...target, expectedRevision, ...args });
    const first = await execute(0, { operations: [...operations, { op: "activate", id: "drilled" }] });
    const volume = (60 * 50 - Math.PI * 100) * 40;
    assert.ok(Math.abs(first.design.metrics.volume - volume) < 1e-5);
    for (const item of first.design.featureModel.features) assert.ok(item.output?.length, item.command);
    const { results } = await execute(1, { requests });
    assert.equal(results.length, requests.length);
    for (const result of results) {
      if (result.file) assert.ok(readFileSync(result.path).length > 50, result.command);
      else assert.ok(result.value != null && (typeof result.value !== "number" || Number.isFinite(result.value)), result.command);
    }
    const value = command => results.find(item => item.command === command).value;
    assert.ok(Math.abs(value("measure.volume") - volume) < 1e-5);
    assert.equal(value("select.parallelTo").length, 4);
    assert.equal(value("select.derivedFrom").length, 1);
    assert.equal(value("select.joining").length, 1);
    assert.equal(value("measure.radius"), 10);
    assert.equal(value("sheetmetal.bends")[0].angle, 90);
    assert.equal(value("measure.massProperties").principalAxes.length, 3);
    for (const item of imports) item.inputs = { file: results.find(result => result.command === item.inputs.file).file };
    const second = await execute(1, { operations: [...imports, { op: "activate", id: "files.stepImport" }] });
    assert.equal(second.design.metrics.solidCount, 2);
    for (const result of results) if (result.path) rmSync(result.path);
    const replay = await execute(2, { operations: [{ op: "rebuild" }, { op: "activate", id: "files.load" }] });
    assert.ok(Math.abs(replay.design.metrics.volume - volume) < 1e-5);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("candidate and working files preserve curves, sheets and open meshes across restores", async () => {
  const directory = mkdtempSync(join(tmpdir(), "minicad-outputs-"));
  const store = new Store(directory);
  try {
    const project = await store.dispatch("create");
    const target = { projectId: project.id, modelFile: project.modelFile };
    const execute = (expectedRevision, operations, extra) =>
      store.dispatch("execute", { ...target, expectedRevision, operations, fromWorkbench: true, ...extra });
    const first = await execute(0, [line("line", [0, 0], [20, 0])]);
    assert.equal(first.design.preview.indices, 0);
    assert.equal(first.design.preview.edges, 6);
    const second = await execute(1, [line("rail", [0, 5], [20, 5]), feature("skin", "surface.ruled", { first: "@line", second: "@rail" })]);
    assert.equal(second.design.metrics.faceCount, 1);
    const tessellate = [feature("mesh", "files.tessellate", { body: "@skin" })];
    const prior = await store.dispatch("process_state", target);
    const preview = await execute(2, tessellate, { commit: false });
    assert.ok(preview.preview);
    assert.equal((await store.dispatch("process_state", target)).id, prior.id);
    const trial = await execute(2, tessellate, { commit: false, fromWorkbench: false });
    assert.deepEqual(preview.metrics, trial.metrics);
    const third = await store.dispatch("commit", { ...target, expectedRevision: 2, runId: trial.runId });
    assert.equal(third.design.geometryType, "mesh");
    assert.equal(third.design.metrics.closed, false);
    assert.ok(Math.abs(third.design.metrics.area - 100) < 1e-6);
    assert.equal(third.workingTreeChanged, false);
    const meshFile = join(project.directory, "model.mesh.stl");
    const original = readFileSync(meshFile);
    const { results } = await store.dispatch("execute", { ...target, expectedRevision: 3, requests: [
      { command: "files.stl", inputs: { body: "@mesh" } }, { command: "measure.area", inputs: { body: "@mesh" } },
    ] });
    assert.deepEqual(readFileSync(results[0].path), original);
    assert.ok(Math.abs(results[1].value - 100) < 1e-5);
    const files = () => readdirSync(join(project.directory, "exports"));
    const before = files();
    await assert.rejects(store.dispatch("execute", { ...target, expectedRevision: 3, requests: [
      { command: "files.stl", inputs: { body: "@mesh" } }, { command: "measure.radius", inputs: { edge: "@missing" } },
    ] }));
    assert.deepEqual(files(), before);
    const exported = await store.dispatch("export", { ...target, revision: 3, format: "stl" });
    assert.ok(readFileSync(exported.path).length > 84);
    const solid = await execute(3, [feature("wall", "surface.thicken", { sheet: "@skin", thickness: 3 })]);
    assert.equal(solid.revisions[0].actor, "user");
    assert.ok(Math.abs(solid.design.metrics.volume - 300) < 1e-5);
    const restored = await store.dispatch("restore", { ...target, revision: 3, expectedRevision: 4 });
    assert.equal(restored.workingTreeChanged, false);
    assert.deepEqual(readFileSync(meshFile), original);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("persistent selections and viewport references survive dimension changes and reject missing topology", async () => {
  const directory = mkdtempSync(join(tmpdir(), "minicad-references-"));
  const store = new Store(directory);
  try {
    const project = await store.dispatch("create");
    const target = { projectId: project.id, modelFile: project.modelFile };
    const execute = (expectedRevision, operations) => store.dispatch("execute", { ...target, expectedRevision, operations });
    const first = await execute(0, [box("stock", 60, 50, 40),
      feature("vertical", "select.parallelTo", { body: "@stock", axis: "Z" }),
      feature("round", "part.fillet", { body: "@stock", edges: "@vertical", radius: 2 }),
      feature("bevel", "part.chamfer", { body: "@stock", edges: { ref: "stock", kind: "edges", index: 0 }, distance: 1 })]);
    const bindings = first.design.featureModel.features.at(-1).bindings;
    assert.equal(Object.keys(bindings).length, 1);
    const next = await execute(1, [box("stock", 65, 50, 40)]);
    assert.deepEqual(next.design.featureModel.features.at(-1).bindings, bindings);
    assert.ok(next.design.metrics.volume > first.design.metrics.volume);
    const sphere = feature("stock", "part.sphere", { radius: 8 });
    await assert.rejects(execute(2, [{ op: "remove_feature", id: "vertical" }, { op: "remove_feature", id: "round" }, sphere]),
      error => error.code === "REFERENCE_UNRESOLVED" && error.details.featureId === "bevel");
    assert.equal((await store.dispatch("get", target)).head, 2);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
