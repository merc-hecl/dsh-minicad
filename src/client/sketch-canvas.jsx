import React, { useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { arcGeometry } from "../shared/sketch.js";
import { arcEnd, dimensionLabel, draw, entitiesOf, length, rounded } from "./sketch-edit.js";

function fitView(drawing, width, height) {
  if (!drawing.points.length) return { x: 0, y: 0, scale: Math.max(1, Math.min(width / 140, height / 90)) };
  const pts = [...drawing.points], entities = entitiesOf(drawing);
  for (const curve of drawing.curves.filter(c => c.center)) {
    const { x, y } = entities.get(curve.center);
    const r = curve.radius ?? arcGeometry(curve, entities).radius;
    pts.push({ x: x - r, y: y - r }, { x: x + r, y: y + r });
  }
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.max(...ys), bottom = Math.min(...ys);
  return { x: (left + right) / 2, y: (top + bottom) / 2,
    scale: 0.76 * Math.min(width / Math.max(5, right - left), height / Math.max(5, top - bottom)) };
}

function gridStep(scale) {
  const base = 10 ** Math.floor(Math.log10(18 / scale));
  return [1, 2, 5, 10].map(n => n * base).find(step => step * scale >= 18);
}

export function SketchCanvas({ drawing, mode, construction, selection, select, change, drag, drop, locked, snap, tr,
  anchors, setAnchors, highlight, conflicts, numbers, editDimension }) {
  const ref = useRef(null), press = useRef(null), pattern = useId().replaceAll(":", "");
  const [box, setBox] = useState({ width: 800, height: 500 });
  const [view, setView] = useState(null);
  const [cursor, setCursor] = useState(null);
  const initial = useRef(drawing);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => {
      if (width && height) setBox({ width, height });
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  const { width, height } = box;
  const frame = view ?? fitView(initial.current, width, height);
  const { scale } = frame, step = gridStep(scale);
  const ox = width / 2 - frame.x * scale, oy = height / 2 + frame.y * scale;
  const sx = p => ox + p.x * scale, sy = p => oy - p.y * scale;
  const entities = entitiesOf(drawing);
  const selected = id => selection.includes(id) || highlight.includes(id);
  const local = event => {
    const rect = ref.current.getBoundingClientRect();
    return { x: (event.clientX - rect.left - ox) / scale, y: (oy - event.clientY + rect.top) / scale };
  };
  function zoom(ratio, anchor) {
    const k = Math.max(0.001, Math.min(5000, scale * ratio));
    setView({ scale: k, x: anchor.x - (anchor.x - frame.x) * scale / k,
      y: anchor.y - (anchor.y - frame.y) * scale / k });
  }
  function snapped(event, skip) {
    const p = local(event);
    if (snap && !event.altKey) {
      let closest, limit = 9 / scale;
      for (const v of drawing.points) {
        const d = length(p, v);
        if (v.id !== skip && d < limit) { limit = d; closest = v; }
      }
      if (closest) return closest;
      for (const axis of ["x", "y"]) {
        const grid = Math.round(p[axis] / step) * step;
        if (Math.abs(p[axis] - grid) * scale < 5) p[axis] = grid;
      }
    }
    return { x: rounded(p.x), y: rounded(p.y) };
  }
  function place(position) {
    const locations = [...anchors, position];
    const count = mode === "point" ? 1 : mode === "arc" ? 3 : 2;
    if (locations.length < count) { setAnchors(locations); return; }
    const next = draw(drawing, mode, locations, construction);
    if (!next) return;
    change(next);
    setAnchors(mode === "line" && !position.id ? [next.points.at(-1)] : []);
  }
  function down(e) {
    if (locked || e.button > 1) return;
    const id = e.target.dataset.id;
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus({ preventScroll: true });
    press.current = { x: e.clientX, y: e.clientY, id, frame, pan: e.button === 1 || mode === "select" && !id };
  }
  function move(e) {
    const start = press.current;
    const p = snapped(e, start?.id);
    setCursor(p);
    if (!start || locked) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (!start.moved && Math.hypot(dx, dy) < 3) return;
    start.moved = true;
    if (start.pan) {
      setView({ ...start.frame, x: start.frame.x - dx / scale, y: start.frame.y + dy / scale });
      return;
    }
    const item = entities.get(start.id);
    if (mode === "select" && item && !item.kind && !item.fixed) {
      start.dragged = true;
      drag({ point: item.id, x: p.x, y: p.y });
    }
  }
  function up(e) {
    const start = press.current;
    press.current = null;
    if (!start) return;
    if (start.dragged) { drop(); return; }
    if (locked || start.pan && start.moved || e.button === 1) return;
    if (mode !== "select") { place(snapped(e)); return; }
    select(start.id, e.ctrlKey || e.shiftKey || e.metaKey);
  }
  const edge = (a, b) => `M ${sx(a)} ${sy(a)} L ${sx(b)} ${sy(b)}`;
  function arcPath(c, a, b) {
    const r = length(c, a) * scale;
    const sign = (a.x - c.x) * (b.y - c.y) - (a.y - c.y) * (b.x - c.x);
    return `M ${sx(a)} ${sy(a)} A ${r} ${r} 0 0 ${sign < 0 ? 1 : 0} ${sx(b)} ${sy(b)}`;
  }
  function guide() {
    const [a, b] = anchors;
    if (!a || !cursor) return null;
    if (mode === "circle") return <circle cx={sx(a)} cy={sy(a)} r={length(a, cursor) * scale} />;
    if (mode === "rectangle") return <rect x={Math.min(sx(a), sx(cursor))} y={Math.min(sy(a), sy(cursor))}
      width={Math.abs(sx(a) - sx(cursor))} height={Math.abs(sy(a) - sy(cursor))} />;
    if (mode === "arc" && b) {
      const end = arcEnd(a, b, cursor);
      return <path d={edge(a, b) + edge(a, end) + arcPath(a, b, end)} />;
    }
    return <path d={edge(a, cursor)} />;
  }
  function curvePath(curve) {
    if (curve.kind === "circle") {
      const center = entities.get(curve.center), r = curve.radius * scale;
      return `M ${sx(center) - r} ${sy(center)} a ${r} ${r} 0 1 0 ${r * 2} 0 a ${r} ${r} 0 1 0 ${-r * 2} 0`;
    }
    const a = entities.get(curve.start), b = entities.get(curve.end);
    if (curve.kind === "line") return edge(a, b);
    const { radius, sweep } = arcGeometry(curve, entities), r = radius * scale;
    return `M ${sx(a)} ${sy(a)} A ${r} ${r} 0 ${Math.abs(sweep) > Math.PI ? 1 : 0} ${sweep < 0 ? 1 : 0} ${sx(b)} ${sy(b)}`;
  }
  function annotation(rule) {
    const [obj, other] = rule.refs.map(id => entities.get(id));
    const a = entities.get(obj.start ?? obj.center) ?? obj, b = entities.get(obj.end) ?? other;
    const center = entities.get(obj.center);
    const x = center ? sx(center) : b ? (sx(a) + sx(b)) / 2 : sx(a);
    const y = center ? sy(center) - scale * (obj.radius ?? arcGeometry(obj, entities).radius) :
      b ? (sy(a) + sy(b)) / 2 : sy(a);
    const symbol = { diameter: "Ø", radius: "R", dx: "ΔX ", dy: "ΔY ", x: "X ", y: "Y " }[rule.kind] ?? "";
    const offset = ["y", "dy"].includes(rule.kind) ? 26 : 10;
    return <text key={rule.id} x={x + (b && !center ? 6 : 0)} y={y - offset}
      className="mc-sketch-label" data-error={conflicts.has(rule.id)} textAnchor="middle" onPointerDown={e => e.stopPropagation()}
      onClick={() => editDimension(rule)}>{symbol}{dimensionLabel(rule.value, numbers)}</text>;
  }
  const space = step * scale;
  return <div className="mc-sketch-stage">
    <svg ref={ref} tabIndex={0} aria-label={tr("草图画布", "Sketch canvas")} data-mode={mode} width="100%" height="100%"
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { press.current = null; drag(null); }}
      onPointerLeave={() => setCursor(null)} onWheel={e => zoom(Math.exp(-e.deltaY * 0.0014), local(e))}>
      <defs><pattern id={pattern} patternUnits="userSpaceOnUse" width={space} height={space} x={ox} y={oy}>
        <path d={`M ${space} 0 H 0 V ${space}`} fill="none" stroke="var(--mc-border)" strokeWidth="1.2" />
      </pattern></defs>
      <rect width="100%" height="100%" fill={`url(#${pattern})`} />
      <path d={`M 0 ${oy} H ${width} M ${ox} 0 V ${height}`} stroke="var(--mc-muted)" opacity=".6" />
      <circle cx={ox} cy={oy} r="3" fill="var(--mc-muted)" />
      <text x={width - 20} y={Math.min(height - 32, Math.max(20, oy - 7))} fill="var(--mc-muted)">X</text>
      <text x={Math.min(width - 20, Math.max(8, ox + 6))} y="18" fill="var(--mc-muted)">Y</text>
      {drawing.curves.map(c => {
        const d = curvePath(c);
        return <g key={c.id} className="mc-sketch-curve" data-selected={selected(c.id)} data-error={conflicts.has(c.id)}>
          <path d={d} strokeDasharray={c.construction ? "7 5" : undefined} />
          <path d={d} data-id={c.id} stroke="transparent" strokeWidth="14" pointerEvents="stroke" />
        </g>;
      })}
      <g stroke="var(--mc-accent)" fill="none" strokeDasharray="5 4" pointerEvents="none">{guide()}</g>
      {drawing.points.map(p => <g key={p.id} className="mc-sketch-point" data-selected={selected(p.id)} data-error={conflicts.has(p.id)}>
        {p.fixed ? <rect x={sx(p)-4} y={sy(p)-4} width="8" height="8" /> : <circle cx={sx(p)} cy={sy(p)} r="3.5" />}
        <circle data-id={p.id} cx={sx(p)} cy={sy(p)} r="9" stroke="none" fill="transparent" pointerEvents="all" />
      </g>)}
      {drawing.constraints.filter(r => r.value !== undefined).map(annotation)}
      {cursor && mode !== "select" && <circle cx={sx(cursor)} cy={sy(cursor)} r={cursor.id ? 8 : 4}
        pointerEvents="none" fill="none" stroke="var(--mc-accent)" strokeWidth="2" />}
    </svg>
    <div className="mc-sketch-coordinates">
      <span>{cursor && `X ${rounded(cursor.x)}   Y ${rounded(cursor.y)}`}</span>
      <span>{tr("网格", "Grid")} {rounded(step)} mm</span>
    </div>
    <div className="mc-sketch-zoom">
      <Button size="sm" variant="ghost" aria-label={tr("缩小", "Zoom out")} onClick={() => zoom(0.8, frame)}>−</Button>
      <Button size="sm" variant="ghost" onClick={() => setView(fitView(drawing, width, height))}>{tr("适应", "Fit")}</Button>
      <Button size="sm" variant="ghost" aria-label={tr("放大", "Zoom in")} onClick={() => zoom(1.25, frame)}>+</Button>
    </div>
  </div>;
}
