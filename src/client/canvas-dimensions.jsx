import React, { useLayoutEffect, useRef } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { Vector3 } from "three";
import { stepValue } from "./dimension-input.js";

function Handle({ field, canvas }) {
  const gesture = useRef(null);
  const raw = canvas.draft[field.id] ?? field.value;
  const value = raw !== "" && Number.isFinite(Number(raw)) ? Number(raw) : field.value;
  const change = next => canvas.setDraft(current => ({ ...current, [field.id]: next }));
  function move(event) {
    const g = gesture.current;
    if (!g || event.pointerId !== g.pointer) return;
    const ticks = Math.round((event.clientX - g.x) / 8);
    if (!ticks && !g.moved) return;
    g.moved = true;
    const next = stepValue(g.value, field, ticks);
    if (next === g.next) return;
    g.next = next;
    change(next);
  }
  function cancel() {
    if (gesture.current?.moved) change(gesture.current.raw);
    gesture.current = null;
  }
  const short = field.title.split(/[（(]/)[0].trim() || field.title;
  return <div className="mc-dimension mc-panel" data-focused={canvas.focus === field.id || undefined}>
    <Button variant="ghost" size="sm" title={field.title} disabled={canvas.locked}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        gesture.current = { pointer: event.pointerId, x: event.clientX, value, raw };
      }}
      onPointerMove={move} onPointerCancel={cancel} onLostPointerCapture={cancel}
      onPointerUp={event => {
        const g = gesture.current;
        if (!g) return;
        move(event);
        gesture.current = null;
        if (!g.moved) canvas.open("parameters", field.id);
      }}
      onClick={event => { if (!event.detail) canvas.open("parameters", field.id); }}>
      <span>{short}</span><strong>{value} {field.unit}</strong>
    </Button>
  </div>;
}

export function CanvasDimensions({ runtime, canvas }) {
  const root = useRef(null);
  useLayoutEffect(() => {
    const state = runtime.current, element = root.current;
    if (!state) return;
    const corners = canvas.dimensions.map(({ anchor: { center, size } }) =>
      Array.from({ length: 8 }, (_, i) => new Vector3(...center.map((n,k) => n + size[k] * (i & (1 << k) ? .5 : -.5)))));
    const v = new Vector3();
    const handles = [...element.querySelectorAll(".mc-dimension")];
    const paths = [...element.querySelectorAll("path")];
    state.positionDimensions = () => {
      const w = element.clientWidth, h = element.clientHeight;
      const left = element.getBoundingClientRect().left;
      const top = element.getBoundingClientRect().top;
      const layout = element.closest(".mc-workbench");
      const library = layout.querySelector(".mc-sidebar");
      const min = library && !layout.hasAttribute("data-project-panel-collapsed") ? library.getBoundingClientRect().right - left + 12 : 16;
      const right = layout.querySelector(".mc-canvas-panel")?.getBoundingClientRect().left - left || w;
      const bottom = layout.querySelector(".mc-native-input[data-open]")?.getBoundingClientRect().top - top || h - 120;
      const boxes = [];
      handles.forEach((button,i) => {
        const coords = corners[i].map(point => {
          v.copy(point).project(state.camera);
          return [(v.x + 1) * w / 2, (1 - v.y) * h / 2];
        });
        const xs = coords.map(p => p[0]), ys = coords.map(p => p[1]);
        const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
        const middle = (x0 + x1) / 2;
        const bw = button.offsetWidth, bh = button.offsetHeight;
        const [a,b,x,y] = [
          [middle,y0,middle-bw/2,y0-58],
          [x0,(y0+y1)/2,x0-bw-32,(y0+y1)/2-bh/2],
          [x1,(y0+y1)/2,x1+32,(y0+y1)/2-bh/2]
        ][i];
        const px = Math.max(min, Math.min(x, right - bw - 16));
        let py = Math.max(72, Math.min(y, bottom - bh - 18));
        while (boxes.some(r => px < r.x+r.w+6 && px+bw+6 > r.x && Math.abs(py-r.y) < bh+6)) py += bh+6;
        const visible = px+bw < right && py+bh < bottom && !(px < x1 && px+bw > x0 && py < y1 && py+bh > y0) && a>=0 && a<=w && b>=0 && b<=h;
        button.style.visibility = visible ? "" : "hidden";
        paths[i].setAttribute("d", visible ? "M"+a+","+b+" L"+Math.min(px+bw,Math.max(a,px))+","+Math.min(py+bh,Math.max(b,py)) : "");
        button.style.transform = "translate3d("+px+"px,"+py+"px,0)";
        if (visible) boxes.push({ x:px, y:py, w:bw });
      });
    };
    state.positionDimensions();
    const observer = new ResizeObserver(state.positionDimensions);
    observer.observe(element);
    return () => { observer.disconnect(); state.positionDimensions = null; };
  }, [runtime, canvas]);
  return <div className="mc-dimensions" ref={root}>
    <svg width="100%" height="100%" aria-hidden="true">{canvas.dimensions.map(field => <path key={field.id} />)}</svg>
    {canvas.dimensions.map(field => <Handle key={field.id} canvas={canvas} field={field} />)}
  </div>;
}
