export const capacity = 24;

const ink = "#182633", blue = "#125985", red = "#b33b22", grid = "#b2c2cd";
const escape = s => String(s).replace(/[<>&"']/g, c => "&#" + c.charCodeAt(0) + ";");
const n = value => Number(value.toFixed(3));
const line = (x, y, a, b, color, stroke) =>
  '<path d="M' + n(x) + ' ' + n(y) + 'L' + n(a) + ' ' + n(b) + '" stroke="' + color + '" stroke-width="' + stroke + '"/>';
function label(x, y, content, size, align, color, width) {
  const s = String(content);
  const length = [...s].reduce((w, c) => w + (c.charCodeAt(0) > 255 ? 1 : 0.62) * size, 0);
  const fit = length > width ? ' textLength="' + width + '" lengthAdjust="spacingAndGlyphs"' : "";
  return '<text x="' + n(x) + '" y="' + n(y) + '" font-size="' + size + '" text-anchor="' + align +
    '" fill="' + color + '"' + fit + '>' + escape(s) + '</text>';
}

function scaleFor([w, h]) {
  const limit = Math.min(214 / w, 169 / h);
  const base = 10 ** Math.floor(Math.log10(limit));
  return base * [5, 2.5, 2, 1].find(v => v <= limit / base);
}

function projection(svg, left, top, w, h, scale) {
  const [x, y, width, height] = svg.match(/viewBox="([^"]+)"/)[1].split(/\s+/).map(Number);
  const paths = svg.slice(svg.indexOf(">", svg.indexOf("<svg")) + 1, svg.lastIndexOf("</svg>"))
    .replaceAll(/stroke-width="[^"]+"/g, 'stroke-width="' + 0.48 / scale + '"')
    .replaceAll(/stroke-dasharray="[^"]+"/g, 'stroke-dasharray="' + 2 / scale + ' ' + 1 / scale + '"');
  return '<g transform="translate(' + left + ' ' + top + ') scale(' + w / width + ' ' + h / height +
    ') translate(' + (-x) + ' ' + (-y) + ')">' + paths + '</g>';
}

function marks(rows, left, bottom, scale) {
  const points = rows.map(row => ({ x: left + row.x * scale, y: bottom - row.y * scale, r: row.diameter * scale / 2 }));
  const occupied = [];
  return points.map(({ x, y, r }, i) => {
    const { tag, color } = rows[i];
    const candidates = [9, 17, 27, 39].flatMap(extra => [-1, -3, 1, 3, -2, 0, 2, 4].map(k => {
      const angle = k * Math.PI / 4;
      return { a: x + Math.cos(angle) * (r + extra), b: y + Math.sin(angle) * (r + extra) };
    }));
    const allowed = candidates.filter(({ a, b }) => a > 20 && a < 274 && b > 28 && b < 240);
    const { a, b } = allowed.find(({ a, b }) =>
      !occupied.some(p => Math.hypot(a - p.a, b - p.b) < 11) &&
      !points.some(p => Math.hypot(a - p.x, b - p.y) < 5 + p.r)) ?? allowed[0] ?? candidates[0];
    occupied.push({ a, b });
    const length = Math.hypot(a - x, b - y);
    return line(x - r - 1.3, y, x + r + 1.3, y, color, 0.2) + line(x, y - r - 1.3, x, y + r + 1.3, color, 0.2) +
      line(x + (a - x) * r / length, y + (b - y) * r / length, a, b, color, 0.27) +
      '<circle cx="' + n(a) + '" cy="' + n(b) + '" r="4.8" stroke="' + color + '" stroke-width=".3" fill="white"/>' +
      label(a, b + 1.15, tag, 3.4, "middle", color, 8.2);
  }).join("");
}

export function holeSheet(svg, sheet, revision, name, language) {
  const tr = (zh, en) => language === "en" ? en : zh;
  const scale = scaleFor(sheet.size);
  const [w, h] = sheet.size.map(value => value * scale);
  const l = 151 - w / 2, t = 130 - h / 2, r = l + w, b = t + h;
  const rows = [...sheet.rows.map(row => ({ ...row, tag: "H" + row.number, color: blue })),
    ...sheet.missing.map((row, i) => ({ ...row, tag: "?" + (i + 1), color: red }))];
  const table = rows.slice(0, capacity).map((row, i) => {
    const y = 39 + 8.55 * i;
    return line(287, y + 2.8, 411, y + 2.8, grid, 0.19) +
      [row.tag, n(row.x), n(row.y), n(row.diameter), row.through ? tr("通", "THRU") : n(row.depth)].map((v, k) =>
        label([298, 323, 347, 371, 397][k], y, v, 3.65, "middle", k && row.number ? ink : row.color, 21)).join("");
  }).join("");
  const alerts = [[sheet.missing.length, tr("漏标", "Missing")], [sheet.unresolved.length, tr("失效", "Lost")],
    [sheet.unsupported.length, tr("非轴向", "Off-axis")], [sheet.overflow, tr("超出表格", "Overflow")]]
    .filter(([count]) => count).map(([count, item]) => item + " " + count).join("  /  ");
  const tick = (x, y) => line(x - 1.3, y + 1.3, x + 1.3, y - 1.3, ink, 0.38);
  const dims = line(l, b + 3, l, b + 18, ink, 0.2) + line(r, b + 3, r, b + 18, ink, 0.2) +
    line(l - 2, b + 15, r + 2, b + 15, ink, 0.24) + tick(l, b + 15) + tick(r, b + 15) +
    label(151, b + 13, n(sheet.size[0]), 4, "middle", ink, 32) +
    line(l - 3, b, l - 18, b, ink, 0.2) + line(l - 3, t, l - 18, t, ink, 0.2) +
    line(l - 15, t - 2, l - 15, b + 2, ink, 0.24) + tick(l - 15, b) + tick(l - 15, t) +
    '<g transform="translate(' + (l - 17) + ' 130) rotate(-90)">' + label(0, 0, n(sheet.size[1]), 4, "middle", ink, 32) + '</g>' +
    label(l - 2, b + 6, "0,0", 3.5, "end", blue, 10);
  const ratio = scale >= 1 ? n(scale) + ":1" : "1:" + n(1 / scale);
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="420mm" height="297mm" viewBox="0 0 420 297" font-family="Arial, Microsoft YaHei, sans-serif">',
    '<rect width="420" height="297" fill="white"/><rect x="9" y="9" width="402" height="279" fill="none" stroke="' + ink + '" stroke-width=".55"/>',
    line(287, 9, 287, 288, ink, 0.42), line(9, 251, 411, 251, ink, 0.42),
    label(16, 20, tr("俯视图", "TOP VIEW") + "   /   XY", 4.2, "start", ink, 55),
    label(278, 20, alerts, 4.2, "end", red, 180),
    projection(svg, l, t, w, h, scale), dims, marks(rows, l, b, scale),
    label(294, 20, tr("孔位表", "HOLE TABLE"), 5, "start", ink, 63),
    label(404, 20, "mm", 4, "end", ink, 12),
    line(287, 24, 411, 24, ink, 0.28), line(287, 33, 411, 33, ink, 0.28),
    ...[tr("编号", "ID"), "X", "Y", "Ø", tr("孔壁深度", "DEPTH")].map((v, i) =>
      label([298, 323, 347, 371, 397][i], 30, v, 3.6, "middle", ink, 23)), table,
    label(16, 265, sheet.title, 7.2, "start", ink, 259),
    label(16, 280, name + "   /   " + tr("原点", "ORIGIN") + "  (" + sheet.origin.map(n).join(", ") + ") mm", 4.1, "start", ink, 254),
    label(294, 265, sheet.id, 6, "start", ink, 108),
    label(294, 280, "v" + revision + "    /    " + ratio + "    /    A3    /    1 of 1", 4.1, "start", ink, 110),
    '</svg>',
  ].join("\n");
}
