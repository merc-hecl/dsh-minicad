import React, { useEffect, useRef, useState } from "react";
import { Button, Input, Tooltip, StateDot, IconCloseOutlineRegular,
  IconEyeOutlineRegular, IconEyeOffOutlineRegular, IconBranchOutlineRegular, IconLayersOutlineRegular,
  DisclosureRow, IconRefreshOutlineRegular,
  IconEditOutlineRegular, IconSlidersTwoOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import { ToolMenu } from "./tool-menu.jsx";
import { inputBounds, stepValue } from "./dimension-input.js";
import { validDimension } from "../shared/dimensions.js";

const fmt = n => Number(n.toFixed(4));
const volume = n => fmt(n / 1000) + " cm³";

function Action({ icon: Icon, label, onClick, pressed, disabled, children }) {
  return <Tooltip portal label={label}><Button variant="ghost" size="sm" aria-label={label} aria-pressed={pressed}
    icon={Icon && <Icon size={15} />} disabled={disabled} onClick={onClick}>{children}</Button></Tooltip>;
}

function ObjectTools({ canvas: c, object }) {
  const { tr } = c;
  return <>
    <Action icon={object.visible ? IconEyeOutlineRegular : IconEyeOffOutlineRegular}
      label={object.visible ? tr("隐藏","Hide") : tr("显示","Show")} disabled={c.locked} onClick={() => c.hide(object)} />
    <Action label={tr("隔离","Isolate")} disabled={c.locked} pressed={c.view.isolate === object.id}
      onClick={() => c.isolate(object)}>{tr("隔离","Isolate")}</Action>
  </>;
}

function Group({ title, children }) {
  const [open, setOpen] = useState(false);
  return <DisclosureRow title={title} open={open} expandable expandOnRowClick onToggle={() => setOpen(!open)}>
    <div className="mc-canvas-list">{children}</div>
  </DisclosureRow>;
}

export function CanvasBar({ canvas: c, commands, reference, measure }) {
  const { tr, project, selected, targets, view } = c;
  const hidden = c.objects.some(o => !o.visible) || view.isolate;
  if (!selected && !hidden && c.pickMode === "auto") return null;
  const canRefer = targets.length > 0 && targets.length === view.selection.length && !c.preview;
  const pair = view.selection.length === 2 && view.selection[0].object !== view.selection[1].object;
  const part = view.selection[0];
  const title = view.selection.length > 1 ? view.selection.length + tr(" 项选择"," selected") :
    selected?.name + (part ? " · " + (part.kind === "faces" ? "F" : "E") + (part.index + 1) : "");
  const modes = [["auto",tr("自动选择","Auto select")], ["part",tr("选择零件","Pick parts")], ["face",tr("选择面与边","Pick faces and edges")]];
  return <div className="mc-canvas-bar mc-panel">
    {selected && <>
      <Action icon={IconLayersOutlineRegular} label={title} pressed={c.panel === "objects"} onClick={() => c.open(c.panel === "objects" ? null : "objects")}>
        <span className="mc-object-name">{title}</span>
      </Action>
      {pair && project.design.parts?.length > 1 && <Action label={tr("装配检查","Fit check")} onClick={() => c.open("fit")}>{tr("配合","Fit")}</Action>}
      {c.related.size > 0 && !pair && <Action icon={IconSlidersTwoOutlineRegular} label={tr("调整尺寸","Adjust dimensions")}
        pressed={c.panel === "parameters"} onClick={() => c.open(c.panel === "parameters" ? null : "parameters")}>{tr("调整","Adjust")}</Action>}
      {!part && c.measured && <Action label={tr("包围盒尺寸","Bounding dimensions")} pressed={c.panel === "measure"}
        onClick={() => c.open(c.panel === "measure" ? null : "measure")}>{tr("测量","Measure")}</Action>}
      {canRefer && targets.length <= 2 && <Action label={tr("测量","Measure")} onClick={() => measure(targets)}>{tr("测量","Measure")}</Action>}
      {canRefer && <Action label={tr("引用到对话","Add to chat")} onClick={() => reference(targets)}>{tr("引用","Cite")}</Action>}
    </>}
    {hidden && <Action icon={IconRefreshOutlineRegular} label={tr("恢复显示","Restore visibility")} onClick={c.restore} />}
    <ToolMenu label={tr("选择与操作","Selection and actions")} active={c.pickMode !== "auto"} actions={[
      selected && { id: "isolate", label: view.isolate === selected.id ? tr("退出隔离","End isolation") : tr("隔离","Isolate"), disabled: c.locked, run: () => c.isolate(selected) },
      selected && { id: "hide", label: tr("隐藏","Hide"), disabled: c.locked, run: () => c.hide(selected) },
      selected?.source && { id: "edit", label: tr("编辑特征","Edit feature"), run: () => commands("features", selected.source.id) },
      { id: "catalog", label: tr("CAD 命令","CAD commands"), run: () => commands("catalog") },
      ...modes.map(([id,label]) => ({ id, label, selected: c.pickMode === id, run: () => c.setPickMode(id) })),
    ]} />
    {selected && <Action icon={IconCloseOutlineRegular} label={tr("清除选择","Clear selection")} onClick={() => { c.open(null); c.update({ selection: [] }); }} />}
  </div>;
}

function Parameter({ field, canvas: c }) {
  const { values, locked: disabled } = c;
  const value = values[field.id] ?? field.value;
  const [text, setText] = useState(String(value));
  const input = useRef(null);
  const lower = stepValue(value, field, -1);
  const upper = stepValue(value, field, 1);
  const invalid = !text.trim() || !validDimension(field, Number(text));
  useEffect(() => setText(String(value)), [value]);
  useEffect(() => { if (c.focus === field.id) { input.current?.focus(); input.current?.select(); } }, [c.focus, field.id]);
  function commit() {
    const n = Number(text);
    setText(String(value));
    if (!invalid && n !== value) c.edit(field,n);
  }
  return <div className="mc-canvas-field" data-changed={value !== field.value || undefined}>
    <span title={field.id}>{field.label}{field.unit && " · " + field.unit}
      {value !== field.value && <small>{field.value} → {value}</small>}</span>
    <div className="mc-canvas-step">
      <Button variant="ghost" size="sm" disabled={disabled || lower >= value} onClick={() => c.edit(field,lower)}>−</Button>
      <Input ref={input} type="number" step={field.integer ? 1 : "any"} {...inputBounds(field)}
        aria-label={field.label} aria-invalid={invalid || undefined} disabled={disabled}
        value={text} onChange={e => setText(e.target.value)} onBlur={commit}
        onKeyDown={event => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setText(String(stepValue(invalid ? value : Number(text), field, event.key === "ArrowDown" ? -1 : 1)));
          }
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") { event.stopPropagation(); setText(String(value)); }
        }} />
      <Button variant="ghost" size="sm" disabled={disabled || upper <= value} onClick={() => c.edit(field,upper)}>+</Button>
    </div>
  </div>;
}

function Fit({ canvas: c }) {
  const names = new Map(c.objects.map(o => [o.id, o.name]));
  const { tr, fit } = c;
  if (!fit) return <StateDot state="ongoing" />;
  if (fit.error) return <div role="alert">{fit.error}</div>;
  return fit.items.map(item => <div key={item.from + item.to} className="mc-canvas-pair">
    <span>{names.get(item.from) ?? item.from} · {names.get(item.to) ?? item.to}</span>
    <span>{item.relation === "interference" ? tr("干涉 ","Interference ") + fmt(item.interferenceVolume) + " mm³"
      : item.relation === "contact" ? tr("接触","Contact") : fmt(item.distance) + " mm"}</span>
  </div>);
}

export function CanvasPanel({ canvas: c, commands }) {
  const { tr, panel } = c;
  const [search, setSearch] = useState("");
  const title = { parameters: tr("驱动参数","Parameters"), objects: tr("对象","Objects"),
    measure: tr("包围盒尺寸","Bounding dimensions"), fit: tr("装配检查","Fit check") }[panel];
  if (!panel) return null;
  const fields = c.fields.filter(f => (f.label + " " + f.id).toLowerCase().includes(search.trim().toLowerCase()));
  const related = fields.filter(f => !c.selected || c.related.has(f.id));
  const primary = related.filter(f => f.published || f.id === c.focus);
  const visible = search.trim() ? fields : primary.length ? primary : related.slice(0, 4);
  const extra = fields.filter(f => !visible.includes(f));
  return <section className="mc-panel mc-parameter-panel mc-canvas-panel" aria-label={title}>
    <header className="mc-view-header">
      <strong>{panel === "parameters" && c.selected ? c.selected.name : title}</strong><span className="mc-parameter-version" />
      <Action icon={IconCloseOutlineRegular} label={tr("关闭","Close")} onClick={() => c.open(null)} />
    </header>
    {panel === "parameters" && <div className="mc-canvas-line">
      <Input value={search} placeholder={tr("搜索参数","Search parameters")} onChange={e => setSearch(e.target.value)} />
      <Action pressed={c.labels} label={tr("画布标注","Canvas labels")} onClick={() => c.setLabels(!c.labels)}>{tr("标注","Labels")}</Action>
    </div>}
    <div className="mc-panel-scroll mc-canvas-list" key={panel}>
      {panel === "fit" && <Fit canvas={c} />}
      {panel === "measure" && c.measured?.size.map((length,i) => <div key={i} className="mc-canvas-pair">
        <span>{"XYZ"[i]}</span><span>{fmt(length)} mm</span>
      </div>)}
      {panel === "parameters" && <>
        {visible.map(field => <Parameter key={field.id} field={field} canvas={c} />)}
        {c.current?.result && <div className="mc-canvas-pair">
          <span>{tr("联动结果","Impact")} · {c.modified.length}</span>
          <span>{volume(c.project.design.metrics.volume)} → {volume(c.current.result.metrics.volume)}</span>
        </div>}
        {c.error && <div role="alert">{c.error}</div>}
        {!!extra.length && <Group title={tr("其他参数","Other parameters") + " · " + extra.length}>
          {extra.map(field => <Parameter key={field.id} field={field} canvas={c} />)}
        </Group>}
        <Button variant="outline" size="sm" onClick={() => commands("parameters")}>{tr("参数与表达式","Parameters and expressions")}</Button>
      </>}
      {panel === "objects" && <>
        {c.objects.map(o => <div className="mc-canvas-line" key={o.id}>
          <Button variant="ghost" size="sm" aria-pressed={c.view.active === o.id} disabled={c.locked}
            onClick={() => c.update({ focused: o.id, isolate: c.view.isolate ? o.id : null, visibility: { [o.id]: true } })}>
            <span className="mc-object-name" title={o.properties.material}>{o.properties.code && o.properties.code + " · "}{o.name}</span></Button>
          {o.source && <Action icon={IconEditOutlineRegular} label={tr("编辑特征","Edit feature")} onClick={() => commands("features", o.source.id)} />}
          <ObjectTools canvas={c} object={o} />
        </div>)}
        <Button size="sm" variant="ghost" onClick={c.restore}>{tr("恢复显示","Restore visibility")}</Button>
        <Button size="sm" variant="outline" icon={<IconBranchOutlineRegular size={14} />}
          onClick={() => commands("features")}>{tr("模型结构","Model structure")} · {c.model.features.length}</Button>
      </>}
    </div>
  </section>;
}
