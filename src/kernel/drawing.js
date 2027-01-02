import * as cad from "@classcad/smlibwasm";
import { localizedError } from "../shared/errors.js";
import { Assembly } from "./assembly.js";
import { cylindricalHole } from "./inspection.js";
import { replayMatches, sources } from "./topology.js";
import { unplace } from "./structure.js";
import { holeSheet, capacity } from "./hole-sheet.js";

function bodyOf(shape, part) {
  if (shape instanceof Assembly) return shape.parts.find(p => p.id === part)?.shape;
  if (!part && shape instanceof cad.Part) return shape;
}

function originOf(objects, model, part, face) {
  if (!objects?.trace || !model) return;
  const instance = part && model.assembly?.instances.find(i => i.partId === part);
  const ref = instance?.ref ?? model.output;
  const source = objects.get(ref);
  const index = Array.isArray(source) ? model.objects.filter(o => o.ref === ref).findIndex(o => (o.partId ?? o.id) === part) : -1;
  const body = Array.isArray(source) ? source[index] : source;
  if (!(body instanceof cad.Part)) return;
  const object = Array.isArray(source) ? objects.members(ref)?.[index]?.uid : undefined;
  const wall = instance ? unplace(face, instance.placements) : face;
  const candidates = replayMatches(wall, body.faces());
  if (candidates.length !== 1) return;
  const roots = sources(objects, ref, object, body, candidates[0], "faces");
  const tools = roots.filter(r => r.instance);
  const keys = (tools.length ? tools : roots).map(r => JSON.stringify([r.uid ?? r.ref, r.command, r.instance, r.object, r.transforms]));
  return { key: JSON.stringify(keys.sort()), refs: [...new Set(roots.map(r => r.ref))], driven: tools.length === 1 };
}

function measureHoles(body, part, model, objects) {
  const box = body.bbox(), origin = [box.min.x, box.min.y];
  const holes = [], unsupported = [];
  for (const [face, wall] of body.faces().entries()) {
    const hole = cylindricalHole(body, wall);
    if (!hole?.closedWall) continue;
    const { center, diameter, through, axialSpan: depth, axis } = hole;
    const row = { face, center, diameter, through, depth, x: center[0] - origin[0], y: center[1] - origin[1] };
    if (Math.hypot(...axis.direction.slice(0, 2)) > 1e-6) {
      unsupported.push({ ...row, direction: axis.direction });
      continue;
    }
    holes.push({ ...row, source: originOf(objects, model, part, wall) });
  }
  holes.sort((a, b) => a.y - b.y || a.x - b.x || a.center[2] - b.center[2]);
  return { origin, size: [box.size.x, box.size.y], holes, unsupported };
}

const near = (a, b) => Math.abs(a - b) < 1e-5;
function matches(previous, holes) {
  const peers = holes.filter(h => previous.source?.key === h.source?.key);
  const centered = peers.filter(h => near(h.center[0], previous.center[0]) && near(h.center[1], previous.center[1]));
  if (centered.length === 1) return centered[0];
  if (!previous.source?.driven) return;
  if (peers.length === 1) return peers[0];
  const level = peers.filter(h => near(h.center[2], previous.center[2]));
  if (level.length === 1) return level[0];
}

function rebuild(definition, previous, current, annotate) {
  const { origin, size, holes, unsupported } = current;
  const old = [...(previous?.rows ?? []).filter(r => r.number), ...previous?.unresolved ?? []];
  const links = old.map(a => matches(a, holes));
  const unresolved = [], rows = [];
  for (const [i, original] of old.entries()) {
    const hole = links[i];
    if (hole && links.indexOf(hole) === links.lastIndexOf(hole)) rows.push({ ...hole, number: original.number });
    else if (!annotate) unresolved.push(original);
  }
  let next = previous?.next ?? 1;
  const missing = [];
  for (const hole of holes) {
    if (links.includes(hole) && links.indexOf(hole) === links.lastIndexOf(hole)) continue;
    if (annotate) rows.push({ ...hole, number: next++ });
    else missing.push(hole);
  }
  rows.sort((a, b) => a.number - b.number);
  const overflow = Math.max(0, rows.length + missing.length - capacity);
  const ready = !overflow && !missing.length && !unresolved.length && !unsupported.length;
  return { ...definition, origin, size, rows, next, missing, unresolved, unsupported, overflow, ready };
}

export function updateDrawings(shape, state, operations, model, objects) {
  const definitions = new Map(state?.drawings?.map(d => [d.id, { definition: d, previous: d }]));
  for (const op of operations ?? []) {
    if (op.op === "remove_drawing" && !definitions.delete(op.id))
      throw localizedError("图纸不存在", "Unknown drawing", ": " + op.id);
    if (op.op !== "set_drawing") continue;
    const prior = definitions.get(op.id);
    const part = op.part ?? prior?.definition.part;
    const definition = { id: op.id, title: op.title ?? prior?.definition.title ?? op.id, part };
    if (!op.id.trim() || !definition.title.trim()) throw localizedError("请输入图号和图名", "Enter the drawing ID and title");
    definitions.set(op.id, { definition, previous: prior?.previous?.part === part ? prior?.previous : undefined, annotate: true });
  }
  if (!definitions.size) return;
  const measured = new Map();
  return Array.from(definitions.values(), ({ definition: { id, title, part }, previous, annotate }) => {
    const body = bodyOf(shape, part);
    if (!body && annotate) throw localizedError("请选择一个实体零件", "Select one solid part", ": " + id);
    if (!body) return { ...previous, ready: false, error: "PART_MISSING" };
    if (!measured.has(part)) measured.set(part, measureHoles(body, part, model, objects));
    return rebuild({ id, title, part }, previous, measured.get(part), annotate);
  });
}

export function renderDrawing(shape, state, drawingId, language) {
  const sheet = state.drawings?.find(s => s.id === drawingId);
  if (!sheet) throw localizedError("图纸不存在", "Unknown drawing", ": " + drawingId);
  const body = bodyOf(shape, sheet.part);
  if (!body || sheet.error) throw localizedError("图纸关联零件已失效", "Drawing part is missing");
  const part = state.parts?.find(p => p.id === sheet.part);
  const view = cad.drawingViews(body, "top", { hidden: true });
  const svg = cad.toSvg(view, { margin: 0, stroke: 1 });
  const name = part?.name ?? state.entities?.[0]?.name ?? state.modelFile;
  return Buffer.from(holeSheet(svg, sheet, state.revision, name, language));
}
