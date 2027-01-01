import { fieldRules } from "../shared/design.js";
import * as c from "@classcad/smlibwasm";
import { localizedError } from "../shared/errors.js";
import { sketchContract } from "../shared/sketch.js";
import { sketchProfile } from "./sketch-profile.js";
import { drill, pattern } from "./patterns.js";
import { loft, rib, shell, sweep } from "./forming.js";
import { assemblyMembers, assemblyMates } from "../shared/features.js";
import { compose } from "./structure.js";
import { isDrill, isPattern } from "../shared/feature-dimensions.js";

function polyProfile(points, profile) {
  let path = profile ?? new c.Profile(points[0]);
  for (const point of points.slice(profile ? 0 : 1)) path = path.lineTo(point);
  return path;
}

const xyz = v => [v.x, v.y, v.z];
const bounds = box => ({ min: xyz(box.min), max: xyz(box.max), size: xyz(box.size) });
const closest = pair => ({ point: xyz(pair.point), otherPoint: xyz(pair.otherPoint), distance: pair.distance });
const mass = m => ({ ...m, center: xyz(m.center), principalAxes: m.principalAxes.map(xyz), principalMoments: m.principalMoments });
const bends = list => list.map(({ angle, radius, thickness, kFactor, length, axis }) => ({ angle, radius, thickness, kFactor, length, axis }));
const image = (shape, options) => c.render(shape, { size: [1024, 768], ...options });
const formats = new Set("png html step smb brep usda dxf svg stl glb obj smp".split(" "));

const meshCommands = new Set([
  "part.translate", "part.rotate", "part.scale", "measure.volume", "measure.area", "measure.center",
  "measure.massProperties", "measure.bbox", "picture.render", "files.stl", "files.gltf", "files.obj",
]);
const angles = new Set(["angle", "twist", "startAngle", "endAngle", "taper"]);
const ratios = new Set(["factor", "density", "kFactor", "fraction", "endScale"]);

function command(example, id, zh, en, output, parameters, run) {
  const fields = parameters.split(" ").map(spec => {
    const [key, type = "number"] = spec.replace("?", "").split(":");
    const field = { key, type, required: !spec.endsWith("?") };
    if (type === "drawing") field.contract = sketchContract;
    if (type === "members") field.contract = { schema: assemblyMembers };
    if (type === "mates") field.contract = { schema: assemblyMates };
    if (meshCommands.has(id) && ["body", "bodies"].includes(key)) field.acceptsMesh = true;
    if (type === "number" && !ratios.has(key)) field.unit = angles.has(key) ? "deg" : "mm";
    return { ...field, ...fieldRules(id, field) };
  });
  const mode = formats.has(output) ? "export" : ["query", "selection"].includes(output) ? "query" : "feature";
  const description = isDrill(id)
    ? "Cut into body along negative local Z. Use a planar face (origin at face center), a plane, or omit both for world XY at the body top. x,y offset the origin in local mm. Omit depth for through, specify positive depth for blind. Optional boreDiameter+boreDepth or sinkDiameter+angle (included degrees). For arrays use set_dimension on an instance UID to override a hole."
    : isPattern(id) ? "Copies of body. Use set_dimension on this pattern with a numeric seed field and optionally an output UID for one instance."
    : descriptions.get(id);
  return { example, id, label: { zh, en }, mode, output, fields, ...(description && { description }), run };
}

function datum(type, origin, direction, xDir) {
  const point = [...new c.Vector(origin)];
  if (type === "Point") return { datum: type, origin: point };
  if (type === "Axis") return { datum: type, origin: point, direction: [...new c.Axis(point, direction).direction] };
  const p = new c.Plane(point, xDir, direction);
  return { datum: type, origin: point, normal: [...p.zDir], xDir: [...p.xDir], yDir: [...p.yDir] };
}

const layouts = [
  [46, "locations", "多位置复制", "Locations", "points:points"],
  [47, "grid", "矩形阵列", "Grid", "xSpacing ySpacing xCount:int yCount:int"],
  [48, "polar", "圆周阵列", "Polar", "radius count:int"],
  [49, "hex", "六角阵列", "Hexagonal", "spacing xCount:int yCount:int"],
];
const holeInputs = "body:part diameter face:face? plane:plane? x? y? depth? boreDiameter? boreDepth? sinkDiameter? angle?";
const loftInputs = "ruled:bool? smooth:bool? startTangent:vector? endTangent:vector? closed:bool?";
const sweepInputs = "twist? translational:bool? up:vector? endScale?";
const shellInputs = "outward:bool? sharpCorners:bool?";
const descriptions = new Map([
  ["assembly.compose", "Place Part features or earlier assemblies. Equal refs share a definition. Use properties on feature:<ref> to set code, material and reference. Mates use stable slot IDs with one parent per child. Combine geometric mates or use one joint. Edit with set_mate, remove_mate or set_pose. Read cad_document.assembly for paths, quantities and free degrees. Check joint travel with cad_motion."],
  ["assembly.part", "Define a component from one selected body, including an imported body or @base. Set the part number via properties.code on this feature."],
  ...["part.shell", "part.shellWalls"].map(id => [id,
    "Keep the exterior by default. Set outward to grow outside. Omit sharpCorners for automatic transitions, true for sharp, false for round."]),
  ...["part.loft", "surface.loftedCurves"].map(id => [id,
    "Ordered sections. Use ruled for straight spans or endpoint tangent vectors for smooth transitions. Closed lofts need at least three sections."]),
  ...["part.sweep", "surface.sweptCurve"].map(id => [id,
    "Sweep along path. Optional up controls orientation, twist is in degrees and endScale changes linearly from 1."]),
  ["part.rib", "Extrude an open path along direction and add a centered rib of total thickness. The rib must join the body."],
]);
const registry = [
  command(1, "part.box", "长方体", "Box", "part", "length width height", ({ length, width, height }) => c.Box(length, width, height)),
  command(2, "part.cylinder", "圆柱", "Cylinder", "part", "radius height", ({ radius, height }) => c.Cylinder(radius, height)),
  command(3, "part.cone", "圆锥与圆台", "Cone", "part", "bottomRadius topRadius height", ({ bottomRadius, topRadius, height }) => c.Cone(bottomRadius, topRadius, height)),
  command(4, "part.sphere", "球体", "Sphere", "part", "radius", ({ radius }) => c.Sphere(radius)),
  command(5, "part.torus", "圆环体", "Torus", "part", "majorRadius minorRadius", ({ majorRadius, minorRadius }) => c.Torus(majorRadius, minorRadius)),
  command(6, "part.wedge", "楔体", "Wedge", "part", "length width height topLength", ({ length, width, height, topLength }) => c.Wedge(length, width, height, topLength)),
  command(7, "part.sector", "扇形柱体", "Sector", "part", "radius height angle", ({ radius, height, angle }) => c.Cylinder(radius, height, {arcSize:angle})),
  command(8, "part.annularSector", "环形扇区", "Annular sector", "part", "innerRadius outerRadius height angle", ({ innerRadius, outerRadius, height, angle }) => c.AnnularSector(innerRadius, outerRadius, height, angle, {align:null})),
  command(9, "part.pyramid", "棱锥", "Pyramid", "part", "length width height", ({ length, width, height }) => c.Pyramid(length, width, height)),
  command(10, "part.fuse", "并集", "Union", "part", "body:part tool:parts", ({ body, tool }) => body.fuse(tool)),
  command(11, "part.cut", "差集", "Difference", "part", "body:part tool:parts", ({ body, tool }) => body.cut(tool)),
  command(12, "part.intersect", "交集", "Intersection", "part", "body:part tool:parts", ({ body, tool }) => body.intersect(tool)),
  command(13, "part.merge", "多实体区域划分", "Cells", "parts", "bodies:parts", ({ bodies }) => c.merge(...bodies).cells()),
  command(14, "part.extrude", "拉伸", "Extrude", "part", "profile:sketch height both:bool?", ({ profile, height, both }) => c.extrude(profile, height, {both})),
  command(15, "part.tapered", "带拔模角拉伸", "Tapered extrude", "part", "profile:sketch height taper", ({ profile, height, taper }) => c.extrude(profile, height, {taper})),
  command(16, "part.taperedRound", "圆角过渡拔模拉伸", "Taper, round corners", "part", "profile:sketch height taper", ({ profile, height, taper }) => c.extrude(profile, height, {taper, corners:"round"})),
  command(17, "part.revolve", "旋转成型", "Revolve", "part", "profile:sketch axis:axis angle", ({ profile, axis, angle }) => c.revolve(profile, axis, angle)),
  command(18, "part.swing", "沿闭合轮廓回转", "Swing", "part", "profile:sketch outline:shape", ({ profile, outline }) => c.swing(profile, outline)),
  command(19, "part.loft", "放样", "Loft", "part", "sections:sketches " + loftInputs, loft),
  command(20, "part.sweep", "扫掠", "Sweep", "part", "profile:sketch path:curve " + sweepInputs, sweep),
  command(21, "part.helixSweep", "螺旋扫掠", "Sweep along a helix", "part", "profile:sketch path:curve twist? translational:bool?", ({ profile, path, twist, translational }) => c.sweep(profile, path, {twist, translational})),
  command(22, "part.fillet", "等半径圆角", "Fillet", "part", "body:part edges:edges radius", ({ body, edges, radius }) => body.fillet(edges, radius)),
  command(23, "part.variableFillet", "线性变半径圆角", "Variable fillet", "part", "body:part edges:edges start end", ({ body, edges, start, end }) => body.fillet(edges, {start, end})),
  command(24, "part.radiusLaw", "多点半径控制", "Radius law", "part", "body:part edges:edges law:pairs", ({ body, edges, law }) => body.fillet(edges, new Map(law))),
  command(25, "part.setback", "退让圆角", "Set-back corner", "part", "body:part edges:edges radius setback", ({ body, edges, radius, setback }) => body.fillet(edges, radius, {setback})),
  command(26, "part.g2Fillet", "G2连续圆角", "G2 fillet", "part", "body:part edges:edges radius", ({ body, edges, radius }) => body.fillet(edges, radius, {continuity:"G2"})),
  command(27, "part.chamfer", "倒角", "Chamfer", "part", "body:part edges:edges distance", ({ body, edges, distance }) => body.chamfer(edges, distance)),
  command(28, "part.chamferLengths", "双距离倒角", "Chamfer, two lengths", "part", "body:part edges:edges distance length2 reference:face", ({ body, edges, distance, length2, reference }) => body.chamfer(edges, distance, {length2, reference})),
  command(29, "part.chamferAngle", "距离角度倒角", "Chamfer at an angle", "part", "body:part edges:edges distance angle reference:face", ({ body, edges, distance, angle, reference }) => body.chamfer(edges, distance, {angle, reference})),
  command(30, "part.chamferCircles", "圆边倒角", "Chamfered circles", "part", "body:part edges:edges distance", ({ body, edges, distance }) => body.chamfer(edges, distance)),
  command(31, "part.shell", "抽壳", "Shell", "part", "body:part thickness openings:faces? " + shellInputs, shell),
  command(32, "part.shellWalls", "不等厚抽壳", "Shell with custom walls", "part", "body:part thickness openings:faces walls:faces wallThickness " + shellInputs, shell),
  command(null, "part.rib", "加强筋", "Rib", "part", "body:part path:curve direction:vector height thickness", rib),
  command(33, "part.offset", "实体偏移", "Offset", "part", "body:part distance", ({ body, distance }) => body.offset(distance)),
  command(34, "part.roundOffset", "圆角过渡偏移", "Rounded offset", "part", "body:part distance", ({ body, distance }) => body.offset(distance, {corners:"round"})),
  command(35, "part.draft", "拔模", "Draft", "part", "body:part faces:faces angle plane:plane", ({ body, faces, angle, plane }) => body.draft(faces, angle, plane)),
  command(36, "part.mirror", "镜像", "Mirror", "part", "body:part plane:plane", ({ body, plane }) => body.mirror(plane)),
  command(37, "part.split", "平面分割", "Split", "parts", "body:part plane:plane", ({ body, plane }) => body.split(plane, "both")),
  command(38, "part.splitSheet", "曲面分割", "Split by a sheet", "parts", "body:part sheet:surface", ({ body, sheet }) => body.split(sheet, "both")),
  command(39, "part.imprint", "投影压印", "Imprint", "part", "body:part curves:curves direction:vector", ({ body, curves, direction }) => body.imprint(curves, direction)),
  command(40, "part.section", "截面轮廓", "Section", "sketch", "body:part plane:plane", ({ body, plane }) => body.section(plane)),
  command(41, "part.moveFaces", "移动面", "Move faces", "part", "body:part faces:faces by:vector", ({ body, faces, by }) => body.moveFaces(faces, by)),
  command(42, "part.offsetFaces", "偏移面", "Offset faces", "part", "body:part faces:faces distance", ({ body, faces, distance }) => body.offsetFaces(faces, distance)),
  command(43, "part.hole", "直孔切削体", "Hole", "part", "radius depth", ({ radius, depth }) => c.Hole(radius, depth)),
  command(44, "part.counterbore", "柱形沉孔切削体", "Counterbore", "part", "radius boreRadius boreDepth depth", ({ radius, boreRadius, boreDepth, depth }) => c.CounterBoreHole(radius, boreRadius, boreDepth, depth)),
  command(45, "part.countersink", "锥形沉孔切削体", "Countersink", "part", "radius sinkRadius depth angle", ({ radius, sinkRadius, depth, angle }) => c.CounterSinkHole(radius, sinkRadius, depth, angle)),
  ...layouts.map(([n, key, zh, en, fields]) => command(n, "part." + key, zh, en, "parts", "body:part " + fields, pattern)),
  command(null, "part.drill", "钻孔", "Drill", "part", holeInputs, drill),
  ...layouts.map(([, key, zh, en, fields]) => command(null, "part.drill" + key[0].toUpperCase() + key.slice(1),
    "钻孔 · " + zh, "Drill · " + en, "part", holeInputs + " " + fields, drill)),
  command(50, "part.translate", "平移", "Translate", "shape", "body:shape by:vector", ({ body, by }) => body.translate(...by)),
  command(51, "part.rotate", "旋转", "Rotate", "shape", "body:shape axis:axis angle", ({ body, axis, angle }) => body.rotate(axis, angle)),
  command(52, "part.scale", "缩放", "Scale", "shape", "body:shape factor origin:vector?", ({ body, factor, origin }) => body.scale(factor, origin)),
  command(53, "sketch.profile", "轮廓绘制", "Profile", "sketch", "points:points", ({ points }) => polyProfile(points).close()),
  command(54, "sketch.profileMirror", "镜像闭合轮廓", "Mirrored profile", "sketch", "points:points radius angle ends:points axis:axis", ({ points, radius, angle, ends, axis }) => polyProfile(ends, polyProfile(points).arc(radius, angle)).mirror(axis).close()),
  command(55, "sketch.rectangle", "矩形", "Rectangle", "sketch", "width height", ({ width, height }) => c.Rectangle(width, height)),
  command(56, "sketch.roundedRectangle", "圆角矩形", "Rounded rectangle", "sketch", "width height radius", ({ width, height, radius }) => c.RoundedRectangle(width, height, radius)),
  command(57, "sketch.circle", "圆", "Circle", "sketch", "radius", ({ radius }) => c.Circle(radius)),
  command(58, "sketch.ellipse", "椭圆", "Ellipse", "sketch", "rx ry", ({ rx, ry }) => c.Ellipse(rx, ry)),
  command(59, "sketch.polygon", "多边形", "Polygon", "sketch", "points:points", ({ points }) => c.Polygon(...points)),
  command(60, "sketch.regularPolygon", "正多边形", "Regular polygon", "sketch", "radius sides:int", ({ radius, sides }) => c.RegularPolygon(radius, sides)),
  command(61, "sketch.triangle", "三角形", "Triangle", "sketch", "width height", ({ width, height }) => c.Triangle(width, height)),
  command(62, "sketch.trapezoid", "梯形", "Trapezoid", "sketch", "width height angle fillet?", ({ width, height, angle, fillet }) => c.Trapezoid(width, height, angle, {fillet})),
  command(63, "sketch.slot", "直槽", "Slot", "sketch", "length width", ({ length, width }) => c.Slot(length, width)),
  command(64, "sketch.arcSlot", "圆弧槽", "Arc slot", "sketch", "radius width angle", ({ radius, width, angle }) => c.ArcSlot(radius, width, angle)),
  command(65, "sketch.text", "文字轮廓", "Text", "sketch", "text:text size", ({ text, size }) => c.Text(text, size)),
  command(66, "sketch.textPath", "沿路径排字", "Text on a path", "sketch", "text:text size path:curve", ({ text, size, path }) => c.Text(text, size, {path})),
  command(67, "sketch.hull", "凸包", "Hull", "sketch", "profiles:sketches points:points?", ({ profiles, points }) => c.Hull(...profiles, ...(points??[]))),
  command(68, "sketch.stroke", "路径加宽", "Stroke", "sketch", "path:curve width", ({ path, width }) => c.Stroke(path, width)),
  command(69, "sketch.makeFace", "外环和内环成面", "Face from wires", "sketch", "outer:curve holes:curves?", ({ outer, holes }) => c.makeFace(outer, ...(holes??[]))),
  command(70, "sketch.union", "草图并集", "Union", "sketch", "profile:sketch tool:sketch", ({ profile, tool }) => profile.fuse(tool)),
  command(71, "sketch.difference", "草图差集", "Difference", "sketch", "profile:sketch tool:sketch", ({ profile, tool }) => profile.cut(tool)),
  command(72, "sketch.intersection", "草图交集", "Intersection", "sketch", "profile:sketch tool:sketch", ({ profile, tool }) => profile.intersect(tool)),
  command(73, "sketch.xor", "草图异或", "Exclusive or", "sketch", "profile:sketch tool:sketch", ({ profile, tool }) => profile.xor(tool)),
  command(74, "sketch.offset", "草图偏移", "Offset", "sketch", "profile:sketch distance", ({ profile, distance }) => profile.offset(distance)),
  command(75, "sketch.fillet", "顶点圆角", "Corner fillet", "sketch", "profile:sketch radius", ({ profile, radius }) => profile.fillet(radius)),
  command(76, "sketch.chamfer", "顶点倒角", "Corner chamfer", "sketch", "profile:sketch distance", ({ profile, distance }) => profile.chamfer(distance)),
  command(77, "sketch.filletEllipse", "椭圆交点圆角", "Fillet at an ellipse", "sketch", "profile:sketch radius", ({ profile, radius }) => profile.fillet(radius)),
  command(78, "sketch.mirror", "草图镜像", "Mirror", "sketch", "profile:sketch axis:axis", ({ profile, axis }) => profile.mirror(axis)),
  command(79, "sketch.onFace", "附着到面", "On a face", "sketch", "profile:sketch face:face", ({ profile, face }) => profile.on(face)),
  command(80, "curve.line", "线段", "Line", "edge", "start:vector end:vector", ({ start, end }) => c.Line(start, end)),
  command(81, "curve.polarLine", "极坐标线段", "Polar line", "edge", "start:vector length angle", ({ start, length, angle }) => c.PolarLine(start, length, angle)),
  command(82, "curve.polyline", "折线", "Polyline", "wire", "points:points closed:bool?", ({ points, closed }) => c.Polyline(...points, {close:closed})),
  command(83, "curve.filletPolyline", "圆角折线", "Rounded polyline", "wire", "points:points radius closed:bool?", ({ points, radius, closed }) => c.FilletPolyline(...points, {radius, close:closed})),
  command(84, "curve.centerArc", "圆心圆弧", "Arc by center", "edge", "center:vector radius startAngle angle", ({ center, radius, startAngle, angle }) => c.CenterArc(center, radius, startAngle, angle)),
  command(85, "curve.threePointArc", "三点圆弧", "Arc by 3 points", "edge", "start:vector through:vector end:vector", ({ start, through, end }) => c.ThreePointArc(start, through, end)),
  command(86, "curve.radiusArc", "半径圆弧", "Arc by radius", "edge", "start:vector end:vector radius", ({ start, end, radius }) => c.RadiusArc(start, end, radius)),
  command(87, "curve.sagittaArc", "矢高圆弧", "Arc by sagitta", "edge", "start:vector end:vector sagitta", ({ start, end, sagitta }) => c.SagittaArc(start, end, sagitta)),
  command(88, "curve.tangentArc", "相切圆弧", "Tangent arc", "edge", "start:vector end:vector tangent:vector", ({ start, end, tangent }) => c.TangentArc(start, end, tangent)),
  command(89, "curve.ellipticalArc", "椭圆弧", "Elliptical arc", "edge", "center:vector rx ry startAngle endAngle", ({ center, rx, ry, startAngle, endAngle }) => c.EllipticalArc(center, rx, ry, startAngle, endAngle)),
  command(90, "curve.spline", "插值样条", "Spline", "edge", "points:points closed:bool?", ({ points, closed }) => c.Spline(...points, {closed})),
  command(91, "curve.splineTangents", "带端点切向的样条", "Spline with tangents", "edge", "points:points tangents:points", ({ points, tangents }) => c.Spline(...points, {tangents})),
  command(92, "curve.bezier", "贝塞尔曲线", "Bézier curve", "edge", "points:points", ({ points }) => c.Bezier(...points)),
  command(93, "curve.helix", "圆柱螺旋线", "Helix", "edge", "pitch height radius", ({ pitch, height, radius }) => c.Helix(pitch, height, radius)),
  command(94, "curve.conicalHelix", "圆锥螺旋线", "Conical helix", "edge", "pitch height radius endRadius", ({ pitch, height, radius, endRadius }) => c.Helix(pitch, height, radius, {endRadius})),
  command(95, "curve.makeCompatible", "曲线兼容化", "Compatible curves", "edges", "edges:edges", ({ edges }) => c.makeCompatible(...edges)),
  command(96, "curve.removeKnots", "删除节点", "Knot removal", "edge", "edge:edge", ({ edge }) => edge.removeKnots()),
  command(97, "curve.fitCurve", "曲线拟合", "Fitted curve", "edge", "points:points tolerance", ({ points, tolerance }) => c.fitCurve(points, {tolerance})),
  command(98, "curve.through", "曲线过指定点", "Through a point", "edge", "edge:edge point:vector", ({ edge, point }) => edge.through(point)),
  command(99, "curve.match", "端点与切向匹配", "Match an end", "edge", "edge:edge end:vector endTangent:vector", ({ edge, end, endTangent }) => edge.match({end, endTangent})),
  command(100, "curve.wireFillet", "线框圆角", "Corner fillet", "wire", "wire:wire radius", ({ wire, radius }) => wire.fillet(radius)),
  command(101, "curve.wireOffset", "线框偏移", "Parallel curves", "wire", "wire:wire distance", ({ wire, distance }) => wire.offset(distance)),
  command(102, "curve.toArcs", "直线与圆弧逼近", "Lines and arcs", "wire", "edge:edge tolerance", ({ edge, tolerance }) => edge.toArcs(tolerance)),
  command(103, "curve.intersections", "曲线求交", "Intersections", "query", "edge:edge other:edge", ({ edge, other }) => edge.intersections(other)),
  command(104, "surface.surface", "点阵插值曲面", "Surface through points", "surface", "grid:grid", ({ grid }) => c.surface(grid)),
  command(105, "surface.controlPoints", "控制点曲面", "Surface on control points", "surface", "grid:grid", ({ grid }) => c.surface(grid, {interpolate:false})),
  command(106, "surface.cloud", "点云拟合曲面", "Surface through a cloud", "surface", "points:points", ({ points }) => c.surface(points)),
  command(107, "surface.ruled", "直纹面", "Ruled surface", "surface", "first:curve second:curve", ({ first, second }) => c.ruled(first, second)),
  command(108, "surface.network", "曲线网格曲面", "Curve network", "surface", "u:curves v:curves", ({ u, v }) => c.network(u, v)),
  command(109, "surface.toNurbs", "转为NURBS", "To NURBS", "shape", "body:shape", ({ body }) => body.toNurbs()),
  command(110, "surface.offsetSheet", "曲面偏移", "Offset sheet", "surface", "sheet:surface distance", ({ sheet, distance }) => sheet.offset(distance)),
  command(111, "surface.trim", "曲面裁剪", "Trim", "surface", "sheet:surface path:curve keep:vector", ({ sheet, path, keep }) => sheet.trim(path, keep)),
  command(112, "surface.push", "局部推拉", "Push", "shape", "body:shape face:face point:vector distance", ({ body, face, point, distance }) => body.push(face, point, {by:distance})),
  command(113, "surface.surfaceFillet", "曲面圆角", "Blend between surfaces", "surface", "first:surface second:surface radius", ({ first, second, radius }) => c.surfaceFillet(first, second, radius)),
  command(114, "surface.bridge", "曲面桥接", "Bridge", "surface", "first:edge second:edge", ({ first, second }) => c.blend(first, second)),
  command(115, "surface.fill", "边界填充", "Fill", "surface", "edges:edges", ({ edges }) => c.fill(edges)),
  command(116, "surface.extrudedCurve", "拉伸曲面", "Extruded curve", "surface", "path:curve height direction:vector", ({ path, height, direction }) => c.extrude(path, height, {direction})),
  command(117, "surface.revolvedCurve", "旋转曲面", "Revolved curve", "surface", "path:curve axis:axis angle", ({ path, axis, angle }) => c.revolve(path, axis, angle)),
  command(118, "surface.loftedCurves", "曲线放样", "Lofted curves", "surface", "sections:curves " + loftInputs, loft),
  command(119, "surface.loftRails", "带导轨放样", "Loft along rails", "surface", "sections:curves rails:curves", ({ sections, rails }) => c.loft(sections, {rails})),
  command(120, "surface.sweepRails", "双轨扫掠", "Sweep along two rails", "surface", "profile:curve path:curve rail:curve", ({ profile, path, rail }) => c.sweep(profile, path, {rails:rail})),
  command(121, "surface.sweptCurve", "扫掠曲面", "Swept curve", "surface", "profile:curve path:curve " + sweepInputs, sweep),
  command(122, "surface.stitch", "曲面缝合", "Stitch", "shape", "sheets:surfaces", ({ sheets }) => c.stitch(...sheets)),
  command(123, "surface.thicken", "单侧加厚", "Thicken", "part", "sheet:surface thickness", ({ sheet, thickness }) => c.thicken(sheet, thickness)),
  command(124, "surface.thickenBoth", "双侧加厚", "Thicken both ways", "part", "sheet:surface thickness", ({ sheet, thickness }) => c.thicken(sheet, thickness, {both:true})),
  command(125, "sheetmetal.fold", "沿线折弯", "Fold", "part", "body:part line:edge angle radius kFactor?", ({ body, line, angle, radius, kFactor }) => c.fold(body, line, angle, {radius, kFactor})),
  command(126, "sheetmetal.flange", "翻边", "Flange", "part", "body:part edge:edge length radius angle? kFactor?", ({ body, edge, length, radius, angle, kFactor }) => c.flange(body, edge, length, {radius, angle, kFactor})),
  command(127, "sheetmetal.tab", "局部折弯", "Fold a tab", "part", "body:part line:edge angle radius kFactor?", ({ body, line, angle, radius, kFactor }) => c.fold(body, line, angle, {radius, kFactor, partial:true})),
  command(128, "sheetmetal.bends", "识别折弯", "Bends", "query", "body:part", ({ body }) => bends(body.bends())),
  command(129, "sheetmetal.unfold", "展开实体", "Unfold", "part", "body:part kFactor?", ({ body, kFactor }) => c.unfold(body, {kFactor})),
  command(130, "sheetmetal.flatPattern", "展开轮廓", "Flat pattern", "sketch", "body:part kFactor?", ({ body, kFactor }) => c.flatPattern(body, {kFactor}).outline),
  command(131, "sheetmetal.bendAllowance", "折弯余量", "Bend allowance", "query", "angle radius thickness kFactor", ({ angle, radius, thickness, kFactor }) => c.bendAllowance(angle, {radius, thickness, kFactor})),
  command(132, "sheetmetal.bendDeduction", "折弯扣除", "Bend deduction", "query", "angle radius thickness kFactor", ({ angle, radius, thickness, kFactor }) => c.bendDeduction(angle, {radius, thickness, kFactor})),
  command(133, "sheetmetal.developedLength", "展开长度", "Developed length", "query", "lengths:numbers radius thickness kFactor angle?", ({ lengths, radius, thickness, kFactor, angle }) => c.developedLength(...lengths, {radius, thickness, kFactor, angle})),
  command(134, "deform.twist", "扭转", "Twist", "shape", "body:shape angle", ({ body, angle }) => c.twist(body, angle)),
  command(135, "deform.twistRange", "局部扭转", "Twist a range", "shape", "body:shape angle start end", ({ body, angle, start, end }) => c.twist(body, angle, {start, end})),
  command(136, "deform.taper", "锥度变形", "Taper", "shape", "body:shape factor", ({ body, factor }) => c.taper(body, factor)),
  command(137, "deform.bend", "弯曲", "Bend", "shape", "body:shape angle radius", ({ body, angle, radius }) => c.bend(body, angle, {radius})),
  command(138, "deform.unroll", "圆柱展平", "Unroll", "shape", "body:shape radius axis:axis?", ({ body, radius, axis }) => c.unroll(body, {radius, axis})),
  command(139, "deform.lattice", "点阵变形", "Lattice", "shape", "body:shape count:int index:vector by:vector", ({ body, count, index, by }) => new c.Lattice(body, count).move(index, by).apply(body)),
  command(140, "select.top", "顶部面", "Top", "selection", "body:shape", ({ body }) => body.faces().top()),
  command(141, "select.nearest", "最近边", "Nearest", "selection", "body:shape point:vector", ({ body, point }) => body.edges().nearest(point)),
  command(142, "select.at", "过点边", "Through a point", "selection", "body:shape point:vector", ({ body, point }) => body.edges().atPoint(point)),
  command(143, "select.hitBy", "射线命中面", "Met by a ray", "selection", "body:shape point:vector direction:vector", ({ body, point, direction }) => body.faces().hitBy(point, direction)),
  command(144, "select.parallelTo", "平行边", "Parallel", "selection", "body:shape axis:axis", ({ body, axis }) => body.edges().parallelTo(axis)),
  command(145, "select.concave", "凹边", "Concave", "selection", "body:shape", ({ body }) => body.edges().concave()),
  command(146, "select.circles", "圆边", "Circles", "selection", "body:shape", ({ body }) => body.edges().circles()),
  command(147, "select.cylinders", "圆柱面", "Cylinders", "selection", "body:shape", ({ body }) => body.faces().cylinders()),
  command(148, "select.facingUp", "朝上平面", "Flat, facing up", "selection", "body:shape axis:axis", ({ body, axis }) => body.faces().planar().facing(axis)),
  command(149, "select.facing", "指定朝向", "Facing", "selection", "body:shape direction:vector", ({ body, direction }) => body.faces().facing(direction)),
  command(150, "select.fillets", "圆角面", "Fillets", "selection", "body:shape", ({ body }) => body.faces().fillets()),
  command(151, "select.largest", "最大圆柱面", "Largest", "selection", "body:shape", ({ body }) => body.faces().cylinders().largest()),
  command(152, "select.groupBy", "按半径分组", "Grouped by radius", "selection", "body:shape index:int", ({ body, index }) => body.faces().cylinders().groupBy("radius")[index]),
  command(153, "select.neighbors", "相邻面", "Neighbors", "selection", "face:face", ({ face }) => face.neighbors()),
  command(154, "select.chain", "面到圆边", "Faces to edges", "selection", "body:shape", ({ body }) => body.faces().top().edges().circles()),
  command(155, "select.new", "新生成的面", "New faces", "selection", "body:shape sources:shapes", ({ body, sources }) => body.faces().newSince(sources)),
  command(156, "select.derivedFrom", "来源面追踪", "Derived from", "selection", "body:shape source:shape", ({ body, source }) => body.faces().derivedFrom(source)),
  command(157, "select.joining", "实体交界边", "Where bodies meet", "selection", "body:shape first:shape second:shape", ({ body, first, second }) => body.edges().joining(first, second)),
  command(158, "select.colored", "面着色", "Face colors", "part", "body:part faces:faces color:text", ({ body, faces, color }) => body.colored(color, {faces})),
  command(null, "select.region", "面区域", "Face region", "selection", "body:part faces:faces", ({ body, faces }) => {
    const items = body.faces();
    if (faces.some(face => !items.some(item => item.equals(face))))
      throw localizedError("所选面不属于目标实体", "Selected face is outside the target body");
    return items.intersection(faces);
  }),
  command(159, "measure.volume", "体积", "Volume", "query", "body:part", ({ body }) => body.volume),
  command(160, "measure.area", "表面积", "Area", "query", "body:shape", ({ body }) => body.area),
  command(161, "measure.center", "体积质心", "Center of mass", "query", "body:shape", ({ body }) => xyz(body.center())),
  command(162, "measure.massProperties", "惯性主轴", "Principal axes", "query", "body:part density?", ({ body, density }) => mass(body.massProperties(density))),
  command(163, "measure.bbox", "包围盒", "Bounding box", "query", "body:shape", ({ body }) => bounds(body.bbox())),
  command(164, "measure.radius", "半径", "Radius", "query", "edge:edge", ({ edge }) => edge.radius),
  command(165, "measure.distanceTo", "最小距离", "Distance", "query", "first:shape second:shape", ({ first, second }) => first.distanceTo(second)),
  command(166, "measure.closestPoint", "最近点", "Closest point", "query", "body:shape point:vector", ({ body, point }) => xyz(body.closestPoint(point))),
  command(167, "measure.closestPoints", "最近点对", "Closest points", "query", "first:shape second:shape", ({ first, second }) => closest(first.closestPoints(second))),
  command(168, "measure.raycast", "射线求交", "Ray", "query", "body:shape point:vector direction:vector", ({ body, point, direction }) => body.raycast(point, direction).map(hit => ({point:xyz(hit.point), distance:hit.distance}))),
  command(169, "measure.intersectionCurves", "相交曲线", "Intersection curves", "edges", "first:shape second:shape", ({ first, second }) => first.intersectionCurves(second)),
  command(170, "measure.silhouette", "轮廓线", "Silhouette", "edges", "body:shape axis:axis", ({ body, axis }) => body.silhouette(axis)),
  command(171, "measure.project", "曲线投影", "Projection", "edges", "body:shape path:curve direction:vector", ({ body, path, direction }) => body.project(path, direction)),
  command(172, "measure.outline", "平面轮廓", "Outline", "edges", "body:shape plane:plane", ({ body, plane }) => body.outline(plane)),
  command(173, "measure.slices", "等间距截面", "Slices", "sketches", "body:part step", ({ body, step }) => body.slices(step)),
  command(174, "mold.fillets", "识别圆角", "Find fillets", "selection", "body:shape", ({ body }) => body.faces().fillets()),
  command(175, "mold.removeFillets", "移除圆角", "Remove fillets", "part", "body:part", ({ body }) => body.removeFillets()),
  command(176, "mold.removeHole", "去除孔", "Remove a hole", "part", "body:part faces:faces", ({ body, faces }) => body.removeFaces(faces)),
  command(177, "mold.removeBoss", "去除凸台", "Remove a boss", "part", "body:part faces:faces", ({ body, faces }) => body.removeFaces(faces)),
  command(178, "mold.noDraft", "零拔模面", "Walls without draft", "selection", "body:part axis:axis", ({ body, axis }) => body.draftAnalysis(axis).vertical),
  command(179, "mold.addDraft", "拔模处理", "Add draft", "part", "body:part faces:faces angle plane:plane", ({ body, faces, angle, plane }) => body.draft(faces, angle, plane)),
  command(180, "mold.undercut", "倒扣分析", "Undercuts", "selection", "body:part axis:axis", ({ body, axis }) => body.draftAnalysis(axis).undercut),
  command(181, "mold.partingLine", "分型线", "Parting line", "curves", "body:part axis:axis", ({ body, axis }) => body.partingLine(axis)),
  command(182, "picture.render", "着色渲染", "Render", "png", "body:shape", ({ body }) => image(body, {})),
  command(183, "picture.lines", "隐线图", "Hidden lines", "png", "body:shape", ({ body }) => image(body, {lines:true})),
  command(184, "picture.drawing", "第一角投影", "Drawing, first angle", "png", "body:shape", ({ body }) => image(body, {drawing:true})),
  command(185, "picture.drawingThird", "第三角投影", "Drawing, third angle", "png", "body:shape", ({ body }) => image(body, {drawing:"third-angle"})),
  command(186, "picture.sheet", "四视图", "Four views", "png", "body:shape", ({ body }) => image(body, {sheet:true})),
  command(187, "picture.show", "交互查看器文件", "3D viewer", "html", "body:shape", ({ body }) => c.htmlPage(body)),
  command(188, "picture.section", "剖切图", "Section", "png", "body:shape plane:plane", ({ body, plane }) => image(body, {section:plane})),
  command(189, "picture.xray", "透视内部", "X-ray", "png", "body:shape", ({ body }) => image(body, {xray:true})),
  command(190, "picture.highlight", "几何高亮", "Highlight", "png", "body:shape faces:faces", ({ body, faces }) => image(body, {highlight:faces})),
  command(191, "picture.highlightAt", "指定位置高亮", "Highlight at a point", "png", "body:shape point:vector", ({ body, point }) => image(body, {highlightAt:point})),
  command(192, "picture.markers", "标记点", "Markers", "png", "body:shape point:vector label:text", ({ body, point, label }) => image(body, {markers:[[point, label]]})),
  command(193, "picture.annotate", "尺寸坐标轴与比例", "Size, axes and scale", "png", "body:shape", ({ body }) => image(body, {annotate:true})),
  command(194, "picture.zebra", "斑马纹分析", "Zebra stripes", "png", "body:shape stripes:int", ({ body, stripes }) => image(body, {zebra:{stripes}})),
  command(195, "picture.curvature", "曲率着色", "Curvature", "png", "body:shape", ({ body }) => image(body, {curvature:"max"})),
  command(196, "picture.diff", "图像差异", "Difference", "png", "first:shape second:shape", ({ first, second }) => c.diffImages(image(first, {}), image(second, {})).picture),
  command(197, "files.stepExport", "STEP导出", "STEP", "step", "bodies:shapes", ({ bodies }) => c.toStep(bodies)),
  command(198, "files.stepImport", "STEP 导入", "STEP import", "shape", "file:file", ({ file }) => c.fromStep(file, { strict: true })),
  command(null, "files.solidcraft", "SolidCraft 导入", "SolidCraft import", "shape", "file:file", ({ file }) => c.fromStep(file, { strict: true })),
  command(199, "files.save", "SMB保存", "SMLib file", "smb", "body:shape", ({ body }) => c.toSmb(body, {ascii:false})),
  command(200, "files.brep", "OpenCASCADE格式导出", "OpenCASCADE", "brep", "bodies:parts", ({ bodies }) => c.toBrep(bodies)),
  command(201, "files.load", "SMB读取", "Load", "shape", "file:file", ({ file }) => c.fromSmb(file)),
  command(202, "files.usdExport", "USD导出", "USD", "usda", "bodies:parts", ({ bodies }) => c.toUsd(bodies)),
  command(203, "files.usdImport", "USD导入", "USD import", "shape", "file:file", ({ file }) => c.fromUsd(file.toString("utf8"))),
  command(204, "files.dxfExport", "DXF截面导出", "DXF", "dxf", "profile:sketch", ({ profile }) => c.toDxf(profile)),
  command(205, "files.dxfImport", "DXF导入", "DXF import", "sketch", "file:file", ({ file }) => c.fromDxf(file.toString("utf8"))),
  command(206, "files.views", "带隐藏线的投影视图", "Views with hidden lines", "svg", "body:shape", ({ body }) => c.toSvg(c.drawingViews(body))),
  command(207, "files.stl", "STL导出", "STL", "stl", "body:shape", ({ body }) => c.toStl(body)),
  command(208, "files.stlImport", "STL导入", "STL import", "mesh", "file:file", ({ file }) => c.fromStl(file)),
  command(209, "files.gltf", "GLB导出", "glTF", "glb", "bodies:shapes", ({ bodies }) => c.toGlb(bodies)),
  command(210, "files.obj", "OBJ导出", "OBJ", "obj", "bodies:shapes", ({ bodies }) => c.toObj(bodies)),
  command(211, "files.tessellate", "三角网格化", "Tessellate", "mesh", "body:shape tolerance?", ({ body, tolerance }) => c.tessellate(body, tolerance)),
  command(212, "files.meshBoolean", "网格布尔差", "Mesh Boolean", "mesh", "body:mesh tool:mesh", ({ body, tool }) => body.cut(tool)),
  command(213, "files.decimate", "网格减面", "Decimate", "mesh", "body:mesh fraction", ({ body, fraction }) => body.decimate(fraction)),
  command(null, "datum.point", "基准点", "Datum point", "point", "origin:vector", ({ origin }) => datum("Point", origin)),
  command(null, "datum.axis", "基准轴", "Datum axis", "axis", "origin:vector direction:vector", ({ origin, direction }) => datum("Axis", origin, direction)),
  command(null, "datum.plane", "基准面", "Datum plane", "plane", "origin:vector normal:vector xDir:vector?", ({ origin, normal, xDir }) => datum("Plane", origin, normal, xDir)),
  command(null, "datum.frame", "坐标系", "Coordinate system", "frame", "origin:vector normal:vector xDir:vector", ({ origin, normal, xDir }) => datum("Frame", origin, normal, xDir)),
  command(null, "sketch.constrained", "约束草图", "Constrained sketch", "sketch", "drawing:drawing", ({ drawing }) => sketchProfile(drawing, false)),
  command(null, "curve.constrained", "约束路径", "Constrained path", "wire", "drawing:drawing", ({ drawing }) => sketchProfile(drawing, true)),
  command(null, "sketch.onPlane", "基准面草图", "On plane", "sketch", "profile:sketch plane:plane", ({ profile, plane }) => profile.on(plane)),
  command(null, "sketch.boundary", "外轮廓", "Outer wire", "wire", "face:face", ({ face }) => face.outerWire()),
  command(null, "part.item", "提取对象", "Extract item", "shape", "body:shape", ({ body }) => body),
  command(null, "part.compound", "多实体", "Multiple solids", "parts", "bodies:parts", ({ bodies }) => bodies),
  command(null, "assembly.part", "零件定义", "Part definition", "part", "body:part", ({ body }) => body),
  command(null, "assembly.compose", "装配", "Assembly", "parts", "members:members mates:mates?", compose),
  command(null, "files.smp", "SMP 导出", "SMP export", "smp", "bodies:shapes", ({ bodies }) => c.toSmp(bodies, {ascii:false})),
  command(null, "files.smpImport", "SMP 导入", "SMP import", "shape", "file:file", ({ file }) => c.fromSmp(file)),
];

const byId = new Map(registry.map(spec => [spec.id, spec]));
export function lookup(id) {
  const spec = byId.get(id);
  if (!spec) throw localizedError("未知 CAD 命令", "Unknown CAD command", ": " + id);
  return spec;
}

export function catalog({ group, search, command }) {
  const list = command ? [lookup(command)] : registry;
  return list.filter(({ id, label }) => (!group || id.startsWith(group + ".")) &&
    (!search || [id, label.zh, label.en].some(value => value.toLowerCase().includes(search.toLowerCase()))))
    .map(({ run, ...definition }) => definition);
}
