import React, { useLayoutEffect, useRef, useState } from "react";
import { Vector3 } from "three";
import { Button, Input } from "@deepseek-ai/dsh-client-ui-primitives";

const axes = ["X", "Y", "Z"];
const round = value => Math.round(value * 1000) / 1000;
const numbers = value => String(value).split(",").map(Number);

export function TransformHandles({ tool, runtime }) {
  const root = useRef(null), drag = useRef(null), vectors = useRef([]);
  const { command, center, value, modify } = tool;
  const [stepped, setStepped] = useState(false);
  const rotate = command === "part.rotate";
  const translate = command === "part.translate";
  const offset = numbers(value);
  const valid = translate ? offset.length === 3 && offset.every(Number.isFinite) : Number.isFinite(Number(value));
  useLayoutEffect(() => {
    const state = runtime.current;
    if (!state) return;
    state.positionHandles = () => {
      const element = root.current;
      const { clientWidth: w, clientHeight: h } = element.parentElement;
      const origin = new Vector3(...center);
      if (translate && valid) origin.add(new Vector3(...offset));
      const project = v => {
        v.project(state.camera);
        return [(1 + v.x) * w / 2, (1 - v.y) * h / 2];
      };
      const [x, y] = project(origin.clone());
      element.style.transform = "translate3d(" + x + "px," + y + "px,0)";
      vectors.current = axes.map((axis, i) => {
        const [u, v] = project(origin.clone().setComponent(i, origin.getComponent(i) + 1));
        const dx = u - x, dy = v - y, length = Math.hypot(dx, dy);
        const handle = element.querySelector('[data-axis="' + axis.toLowerCase() + '"]');
        if (handle) {
          handle.hidden = length < 1e-5 && !rotate;
          handle.style.setProperty("--angle", Math.atan2(dy, dx) + "rad");
        }
        return { dx, dy, length };
      });
    };
    state.positionHandles();
    return () => { state.positionHandles = null; };
  }, [tool, runtime]);
  function start(event, axis) {
    if (event.button !== 0 || !valid) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { axis, vector: vectors.current[axis], x: event.clientX, y: event.clientY, offset, angle: Number(value) };
  }
  function move(event) {
    const start = drag.current;
    if (!start) return;
    const { axis, vector: { dx, dy, length } } = start;
    const x = event.clientX - start.x, y = event.clientY - start.y;
    if (rotate) {
      const delta = length < 1e-5 ? x : (y * dx - x * dy) / length;
      const angle = start.angle + delta;
      modify({ axis: { origin: center.join(", "), direction: axes.map((_, i) => +(i === axis)).join(", ") },
        angle: String(stepped || event.shiftKey ? Math.round(angle / 15) * 15 : round(angle)) });
    } else if (length > 1e-5) {
      const by = [...start.offset];
      by[axis] += (x * dx + y * dy) / (length * length);
      by[axis] = stepped || event.shiftKey ? Math.round(by[axis]) : round(by[axis]);
      modify({ by: by.join(", ") });
    }
  }
  return <div className="mc-transform" ref={root}>
    {(translate || rotate) && axes.map((axis, i) => <div key={axis} className="mc-cube-axis" data-axis={axis.toLowerCase()}>
      <Button variant="outline" size="sm" disabled={!valid} aria-label={tool.label + " " + axis}
        onPointerDown={event => start(event, i)} onPointerMove={move} onLostPointerCapture={() => { drag.current = null; }}>
        {axis}
      </Button>
    </div>)}
    <div className="mc-transform-input mc-panel" data-transform={translate || rotate || undefined}>
      {(translate || rotate) && <Button variant="ghost" size="sm" aria-pressed={stepped}
        onClick={() => setStepped(!stepped)}>{rotate ? "15°" : "1 mm"}</Button>}
      <span>{tool.label}</span>
      <Input aria-label={tool.label} value={value} onChange={event => modify({ [tool.key]: event.target.value })} />
      <span>{rotate || tool.unit === "deg" ? "°" : translate || tool.unit === "mm" ? "mm" : ""}</span>
    </div>
  </div>;
}
