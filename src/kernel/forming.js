import * as cad from "@classcad/smlibwasm";
import { localizedError } from "../shared/errors.js";

function failure(field, zh, en, details) {
  return Object.assign(localizedError(zh, en), {
    code: "GEOMETRY_OPERATION_FAILED", details: { field, ...details },
  });
}

export function shell({ body, thickness, openings, walls, wallThickness, outward, sharpCorners }) {
  if (walls && openings.some(open => walls.some(wall => wall.equals(open))))
    throw failure("walls", "开口面与指定壁面重叠", "An opening is also selected as a wall", { related: ["openings"] });
  const corners = sharpCorners == null ? undefined : sharpCorners ? "sharp" : "round";
  return body.shell(thickness, openings, { outward, corners, walls: walls?.map(face => [face, wallThickness]) });
}

export function loft({ sections, ...options }) {
  for (let i = 1; i < sections.length; i++) {
    if (sections[i].equals(sections[i - 1]))
      throw failure("sections", "相邻放样截面重复", "Adjacent loft sections coincide", { path: "sections." + i });
  }
  return cad.loft(sections, options);
}

export function sweep({ profile, path, endScale, ...options }) {
  if (path.isClosed && endScale != null && endScale !== 1)
    throw failure("endScale", "闭合路径的首尾比例必须相等", "A closed path requires equal start and end scales", { related: ["path"] });
  if (endScale != null) options.scale = [1, endScale];
  return cad.sweep(profile, path, options);
}

export function rib({ body, path, direction, height, thickness }) {
  if (path.isClosed) throw failure("path", "加强筋需要开放曲线", "A rib requires an open curve", {});
  const sheet = cad.extrude(path, height, { direction });
  const web = cad.thicken(sheet, thickness, { both: true });
  const result = body.fuse(web);
  if (result.solids().length > body.solids().length || result.volume <= body.volume)
    throw failure("path", "加强筋需要连接到实体并增加材料", "The rib must join the body and add material",
      { related: ["body", "height", "direction"] });
  return result;
}
