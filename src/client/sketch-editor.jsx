import React, { useEffect, useMemo, useRef, useState } from "react";
import { Button, Input, IconCloseOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import { dimensions, orderedRefs, relations, solvedDrawing } from "../shared/sketch.js";
import { effectiveInputs, sketchEdits } from "../shared/feature-dimensions.js";
import { resolveParameters, values } from "../shared/parameters.js";
import { SketchCanvas } from "./sketch-canvas.jsx";
import { dimensionLabel, entitiesOf, freshId, measure, nextId, removeEntities, rounded, useSketchSolve } from "./sketch-edit.js";

const names = {
  coincident: ["重合", "Coincident"], horizontal: ["水平", "Horizontal"], vertical: ["垂直", "Vertical"],
  parallel: ["平行", "Parallel"], perpendicular: ["垂直相交", "Perpendicular"], onLine: ["点在线上", "Point on line"],
  tangent: ["相切", "Tangent"], symmetric: ["对称", "Symmetric"], equal: ["相等", "Equal"],
  distance: ["距离", "Distance"], dx: ["水平距离", "ΔX"], dy: ["竖直距离", "ΔY"],
  x: ["X 坐标", "X position"], y: ["Y 坐标", "Y position"], radius: ["半径", "Radius"], diameter: ["直径", "Diameter"],
};
const modes = {
  select: ["选择", "Select"], point: ["点", "Point"], line: ["直线", "Line"],
  rectangle: ["矩形", "Rectangle"], circle: ["圆", "Circle"], arc: ["圆弧", "Arc"],
};
const status = {
  fully_constrained: ["完全约束", "Fully constrained"], underconstrained: ["欠约束", "Underconstrained"],
  conflict: ["约束冲突", "Conflicting constraints"], failed: ["求解失败", "Solve failed"],
  degenerate: ["几何退化", "Degenerate geometry"],
};

function Dimension({ rule, parameters, tr, cancel, save, Picker }) {
  const [entry, setEntry] = useState(String(rule.value.parameter ?? rounded(rule.value)));
  const parameter = parameters.find(p => p.id === entry);
  const positive = ["radius", "diameter", "distance"].includes(rule.kind);
  const number = parameter ? parameter.value : Number(entry);
  const valid = entry.trim() && Number.isFinite(number) && (!positive || number > 0);
  const submit = () => { if (valid) save({ ...rule, value: parameter ? { parameter: entry } : number }); };
  return <div className="mc-sketch-field">
    <strong>{tr(...names[rule.kind])} · mm</strong>
    {!!parameters.length && <Picker value={parameter ? "p:" + parameter.id : "number"}
      items={[{ id: "number", label: tr("数值", "Value") }, ...parameters.map(p => ({ id: "p:" + p.id, label: p.id }))]}
      onChange={id => setEntry(id === "number" ? String(number) : id.slice(2))} />}
    <Input autoFocus aria-label={tr(...names[rule.kind])} type="number" step="any" value={parameter ? String(number) : entry}
      disabled={!!parameter} onChange={e => setEntry(e.target.value)} onKeyDown={e => {
        if (e.key === "Enter") { e.preventDefault(); submit(); }
      }} />
    <div className="mc-sketch-row">
      <Button size="sm" variant="ghost" onClick={cancel}>{tr("取消", "Cancel")}</Button>
      <Button size="sm" variant="primary" disabled={!valid} onClick={submit}>{tr("确定", "OK")}</Button>
    </div>
  </div>;
}

export function SketchEditor({ project, target, request, feature, command, component, initial, locked, error, clearError, repairControls, run, close, tr, language, Picker }) {
  const features = project.design?.featureModel?.features ?? [];
  const { parameters, parameterError } = useMemo(() => {
    if (!initial.length) return { parameters: project.design?.featureModel?.parameters ?? [] };
    try { return { parameters: resolveParameters(new Map(initial.map(item => [item.id, item.definition]))) }; }
    catch (parameterError) { return { parameters: [], parameterError }; }
  }, [project.design, initial]);
  const [name, setName] = useState(feature?.name ?? tr("草图", "Sketch"));
  const [path, setPath] = useState(command === "curve.constrained");
  const [height, setHeight] = useState("");
  const [mode, setMode] = useState("select"), [selection, setSelection] = useState([]);
  const [anchors, setAnchors] = useState([]), [highlight, setHighlight] = useState([]);
  const [snap, setSnap] = useState(true), [construction, setConstruction] = useState(false);
  const [edit, setEdit] = useState(null), [drag, setDrag] = useState(null), [drop, setDrop] = useState(false);
  const [history, setHistory] = useState(() => {
    const original = feature ? effectiveInputs(feature).drawing : { points: [], curves: [], constraints: [] };
    return { at: 0, steps: [feature?.solution?.points ? solvedDrawing(original, feature.solution) : original] };
  });
  const drawing = history.steps[history.at];
  const numbers = useMemo(() => new Map(parameters.map(p => [p.id, p.value])), [parameters]);
  const input = useMemo(() => initial.length && !parameterError
    ? values(drawing, Object.fromEntries(numbers)) : drawing, [initial, numbers, drawing, parameterError]);
  const preview = useSketchSolve(request, target, input, drag);
  const { solution, pending } = preview;
  const current = useMemo(() => solution?.points ? solvedDrawing(drawing, solution) : drawing, [drawing, solution]);
  const entities = entitiesOf(current);
  const selected = selection.map(id => entities.get(id)).filter(Boolean);
  const single = selected.length === 1 && selected[0];
  const suggested = Object.keys(relations).filter(kind => orderedRefs(kind, selection, entities));
  const ref = useRef(null);
  useEffect(() => { ref.current.focus({ preventScroll: true }); }, []);
  const busy = locked || drop;
  function change(next) {
    clearError();
    setHistory(old => {
      const steps = old.steps.slice(0, old.at + 1).slice(-99);
      return { steps: [...steps, next], at: steps.length };
    });
    setEdit(null);
    setSelection([]);
    setHighlight([]);
  }
  useEffect(() => {
    if (!drop || pending) return;
    if (solution?.points && solution.dof > 0) change(current);
    setDrop(false);
    setDrag(null);
  }, [drop, pending, current, solution]);
  function choose(tool) {
    setMode(tool);
    setSelection([]);
    setHighlight([]);
    setAnchors([]);
    setEdit(null);
  }
  function travel(delta) {
    if (busy || drag || !history.steps[history.at + delta]) return;
    clearError();
    choose("select");
    setHistory({ ...history, at: history.at + delta });
  }
  function select(id, extend) {
    setEdit(null);
    if (!id) setSelection([]);
    else if (selection.includes(id)) setSelection(selection.filter(item => item !== id));
    else setSelection(extend || selection.length && selection.length < 3 ? [...selection, id].slice(-3) : [id]);
  }
  function remove() {
    if (selection.length && !busy) change(removeEntities(current, selection));
  }
  function modify(rule) {
    const existing = drawing.constraints.some(r => r.id === rule.id);
    const constraints = existing ? drawing.constraints.map(r => r.id === rule.id ? rule : r) : [...drawing.constraints, rule];
    change({ ...current, constraints });
  }
  function add(kind) {
    const rule = { id: nextId(current, "R"), kind, refs: selection };
    if (dimensions.has(kind)) setEdit({ ...rule, value: measure(kind, selection, entities) });
    else modify(rule);
  }
  function dimension(rule) {
    choose("select");
    setSelection(rule.refs);
    setEdit(rule);
  }
  function toggle(field) {
    const key = field === "fixed" ? "points" : "curves";
    const enabled = !selected.every(item => item[field]);
    change({ ...current, [key]: current[key].map(item => selection.includes(item.id) ? { ...item, [field]: enabled } : item) });
  }
  function keyboard(event) {
    event.stopPropagation();
    if (event.isComposing || busy) return;
    if (event.key === "Escape") {
      if (edit) setEdit(null);
      else if (anchors.length) setAnchors([]);
      else choose("select");
      return;
    }
    if (event.target.closest('input,textarea,[role="menu"]')) return;
    const key = event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey) {
      if (["z", "y"].includes(key)) { event.preventDefault(); travel(key === "y" || event.shiftKey ? 1 : -1); }
    } else if (key === "delete" || key === "backspace") {
      event.preventDefault();
      remove();
    }
  }
  const extruding = !feature && !path && height !== "";
  const valid = !pending && !parameterError && !!solution?.points && !!current.curves.some(c => !c.construction) && name.trim() &&
    (!extruding || Number.isFinite(Number(height)) && Number(height) !== 0) && !edit && !anchors.length && !drag;
  function save() {
    if (!valid || busy) return;
    const id = feature?.id ?? freshId(features, "f");
    const command = path ? "curve.constrained" : "sketch.constrained";
    const edits = sketchEdits(feature?.command === command ? feature : null, current);
    const sketch = { op: "upsert", id, component: feature?.component ?? component, name: name.trim(),
      command, inputs: { drawing: edits.drawing } };
    const operations = [...initial.map(({ id, definition }) => ({ op: "set_parameter", id, value: definition })), ...edits.operations, sketch];
    if (extruding) operations.push({ op: "upsert", id: freshId([...features, sketch], "f"),
      component, name: name.trim() + " · " + tr("拉伸", "Extrusion"), command: "part.extrude",
      inputs: { profile: "@" + id, height: Number(height) } });
    run({ operations }, tr("约束草图", "Constrained sketch") + " · " + name.trim());
  }
  const failure = parameterError ?? preview.error;
  const problem = failure?.localized?.[language] ?? failure?.message ?? error;
  const nextPoint = mode === "arc" ? [tr("圆心", "Center"), tr("起点", "Start"), tr("终点", "End")][anchors.length] :
    mode === "circle" ? (anchors.length ? tr("半径", "Radius") : tr("圆心", "Center")) : null;
  const issues = solution?.conflicts ?? [];
  const conflicts = new Set(issues);
  for (const rule of drawing.constraints) {
    if (conflicts.has(rule.id)) for (const id of rule.refs) conflicts.add(id);
  }
  const title = solution ? tr(...status[solution.status]) : pending ? tr("求解中", "Solving") : tr("草图", "Sketch");
  return <section ref={ref} role="dialog" aria-label={tr("约束草图", "Constrained sketch")} className="mc-sketch-editor"
    tabIndex={-1} onKeyDown={keyboard}>
    <header className="mc-sketch-bar">
      <strong>{tr("约束草图", "Constrained sketch")} · XY</strong>
      <div className="mc-sketch-row">
        <Button size="sm" variant="ghost" disabled={busy || !history.at} onClick={() => travel(-1)}>{tr("撤销", "Undo")}</Button>
        <Button size="sm" variant="ghost" disabled={busy || history.at + 1 === history.steps.length} onClick={() => travel(1)}>{tr("重做", "Redo")}</Button>
      </div>
      <div className="mc-sketch-row mc-sketch-end">
        <Button size="sm" variant="ghost" disabled={busy} onClick={close}>{tr("取消", "Cancel")}</Button>
        <Button size="sm" variant="primary" disabled={busy || !valid} onClick={save}>
          {locked ? "…" : extruding ? tr("保存并拉伸", "Save and extrude") : tr("保存", "Save")}</Button>
      </div>
    </header>
    <div className="mc-sketch-tools">
      {Object.entries(modes).map(([key, label]) => <Button key={key} variant="ghost" size="sm" disabled={busy}
        aria-pressed={mode === key} onClick={() => choose(key)}>{tr(...label)}</Button>)}
      <div className="mc-sketch-divider" />
      <Button size="sm" variant="ghost" aria-pressed={construction} disabled={busy}
        onClick={() => setConstruction(!construction)}>{tr("构造线", "Construction")}</Button>
      <Button size="sm" variant="ghost" aria-pressed={snap} disabled={busy}
        onClick={() => setSnap(!snap)}>{tr("捕捉", "Snap")}</Button>
      {nextPoint && <span>{nextPoint}</span>}
    </div>
    <SketchCanvas drawing={current} mode={mode} construction={construction} selection={selection} select={select}
      change={change} drag={setDrag} drop={() => setDrop(true)} locked={busy} snap={snap} tr={tr}
      anchors={anchors} setAnchors={setAnchors} highlight={highlight} conflicts={conflicts} numbers={numbers} editDimension={dimension} />
    <aside className="mc-sketch-inspector">
      <div className="mc-sketch-status" role="status" data-error={!!solution && !solution.points}>
        <strong>{title}</strong>
        {solution?.points && <span>{tr("自由度", "DOF")} · {solution.dof}</span>}
      </div>
      {problem && <div role="alert">{problem}</div>}
      {repairControls}
      <fieldset className="mc-sketch-scroll" disabled={busy}>
        <div className="mc-sketch-section">
          <Input aria-label={tr("草图名称", "Sketch name")} value={name} onChange={e => setName(e.target.value)} />
          {!feature && <div className="mc-sketch-row">
            <Button size="sm" variant="ghost" aria-pressed={!path} onClick={() => { clearError(); setPath(false); }}>{tr("闭合轮廓", "Profile")}</Button>
            <Button size="sm" variant="ghost" aria-pressed={path} onClick={() => { clearError(); setPath(true); }}>{tr("连续路径", "Path")}</Button>
          </div>}
          {!feature && !path && <Input type="number" step="any" value={height} onChange={e => { clearError(); setHeight(e.target.value); }}
            aria-label={tr("拉伸高度", "Extrusion height")} placeholder={tr("拉伸高度 · mm（可选）", "Extrude · mm (optional)")} />}
        </div>
        {!!selected.length && <div className="mc-sketch-section">
          <div className="mc-sketch-row">
            <strong>{selection.join(" · ")}</strong>
            <Button size="sm" variant="ghost" className="mc-sketch-end" onClick={() => choose("select")}>{tr("清除选择", "Clear")}</Button>
          </div>
          {single && !single.kind && <span>X {rounded(single.x)}　Y {rounded(single.y)} mm</span>}
          {edit ? <Dimension key={edit.id} rule={edit} parameters={parameters} tr={tr} save={modify} cancel={() => setEdit(null)} Picker={Picker} /> :
            <div className="mc-sketch-row">
              {selected.every(p => !p.kind) && <Button size="sm" variant="outline" aria-pressed={selected.every(p => p.fixed)}
                onClick={() => toggle("fixed")}>{selected.every(p => p.fixed) ? tr("解除固定", "Unfix") : tr("固定", "Fix")}</Button>}
              {selected.every(c => c.kind) && <Button size="sm" variant="outline" aria-pressed={selected.every(c => c.construction)}
                onClick={() => toggle("construction")}>{tr("构造线", "Construction")}</Button>}
              {single?.kind === "arc" && <Button size="sm" variant="outline" onClick={() => toggle("clockwise")}>{tr("反向", "Reverse")}</Button>}
              {suggested.map(kind => <Button key={kind} size="sm" variant="outline" onClick={() => add(kind)}>{tr(...names[kind])}</Button>)}
              <Button size="sm" variant="ghost" onClick={remove}>{tr("删除", "Delete")}</Button>
            </div>}
        </div>}
        <div className="mc-sketch-section">
          <strong>{tr("约束", "Constraints")} · {drawing.constraints.length}</strong>
          {drawing.constraints.map(rule => {
            const conflict = issues.includes(rule.id);
            const redundant = solution?.redundant.includes(rule.id);
            return <div key={rule.id} className="mc-sketch-constraint" data-error={conflict} data-active={edit?.id === rule.id}
              onPointerEnter={() => setHighlight(rule.refs)} onPointerLeave={() => setHighlight([])}>
              <button type="button" onClick={() => {
                if (rule.value !== undefined) { dimension(rule); return; }
                choose("select"); setSelection(rule.refs);
              }}>
                <span>{tr(...names[rule.kind])}
                  {rule.value !== undefined && " · " + dimensionLabel(rule.value, numbers) + " mm"}</span>
                <small>{rule.refs.join(" · ")}{conflict ? tr(" · 冲突", " · Conflict") : redundant ? tr(" · 冗余", " · Redundant") : ""}</small>
              </button>
              <Button size="sm" variant="ghost" icon={<IconCloseOutlineRegular size={14} />}
                aria-label={tr("删除约束", "Remove constraint") + " " + rule.id}
                onClick={() => change({ ...current, constraints: current.constraints.filter(r => r.id !== rule.id) })} />
            </div>;
          })}
        </div>
      </fieldset>
    </aside>
  </section>;
}
