import React, { useState } from "react";
import { Button, Input, Tooltip, StateDot, IconCloseOutlineRegular,
  IconEyeOutlineRegular, IconEyeOffOutlineRegular, IconLayersOutlineRegular, IconContextInjectionOutlineRegular, IconSlidersTwoOutlineRegular,
  DisclosureRow, IconRefreshOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import { selectionParts } from "./canvas-model.js";
import { ToolMenu } from "./tool-menu.jsx";
import { mateLabel } from "./mates.jsx";
const fmt = n => Number(n.toFixed(4));
const vector = v => v.map(fmt).join(", ");

function GeometryDetails({ canvas: { tr, geometry, measured, selected, trace } }) {
  if (geometry?.error) return <div role="alert">{geometry.error}</div>;
  const rows = [
    [tr("代号","Code"), selected.properties.code],
    [tr("材料","Material"), selected.properties.material],
    [tr("包围盒中心","Bounding box center"), measured && vector(measured.center) + " mm"],
    [tr("外形尺寸","Overall size"), measured && vector(measured.size) + " mm"],
  ];
  if (geometry) {
    const { radius, axis, hole, length, area } = geometry;
    if (radius != null && ["cylinder", "circle", "sphere"].includes(geometry.type)) rows.push([hole ? tr("孔径","Bore diameter") : tr("直径","Diameter"), "Ø" + fmt(radius * 2) + " mm"]);
    if (hole) rows.push([tr("孔段深度","Bore span"), fmt(hole.axialSpan) + " mm"]);
    if (axis) rows.push([tr("轴向","Axis direction"), vector(axis.direction)], [tr("轴上一点","Axis point"), vector(axis.origin) + " mm"]);
    if (length != null) rows.push([tr("边长","Edge length"), fmt(length) + " mm"]);
    if (area != null) rows.push([tr("面面积","Face area"), fmt(area) + " mm²"]);
    if (geometry.geometricCenter) rows.push([tr("几何中心","Geometric center"), vector(geometry.geometricCenter) + " mm"]);
  }
  if (trace?.placement) rows.push(
    [tr("钻孔基准原点","Drill datum origin"), vector(trace.placement.origin) + " mm"],
    [tr("特征钻孔方向","Feature drill direction"), vector(trace.placement.direction)]);
  return <div className="mc-object-properties"><dl>{rows.filter(([, value]) => value != null).map(([label, value]) =>
    <React.Fragment key={label}><dt>{label}</dt><dd>{value}</dd></React.Fragment>)}</dl></div>;
}

function Action({ icon: Icon, label, onClick, pressed, disabled, children }) {
  return <Tooltip portal label={label}><Button variant="ghost" size="sm" aria-label={label} aria-pressed={pressed}
    icon={Icon && <Icon size={15} />} disabled={disabled} onClick={onClick}>{children}</Button></Tooltip>;
}

function Ruler({ size }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
    <g transform="rotate(-45 12 12)"><rect x="3" y="8" width="18" height="8" rx="1.5" /><path d="M7 8v3 M10 8v2 M13 8v3 M16 8v2" /></g>
  </svg>;
}

export function CanvasBar({ canvas: c, commands, reference, clear, exit }) {
  const { tr, selected, picks, view } = c;
  const count = picks.length;
  const part = picks[0];
  const parts = count > 1 ? [count + tr(" 项选择"," selected"), ...picks.map(p => p.label)]
    : selected ? selectionParts(c, part) : [];
  const title = parts.join(" · ");
  const toggle = panel => c.open(c.panel === panel ? null : panel);
  return <div className="mc-canvas-bar mc-panel" role="group" aria-label={tr("选择与操作","Selection and actions")}>
    {!selected ? <Action icon={IconLayersOutlineRegular} label={tr("直选面与边","Pick faces and edges directly")}
      pressed={c.directPick} onClick={() => c.setDirectPick(!c.directPick)} /> : <>
      <Action icon={IconLayersOutlineRegular} label={title} pressed={c.panel === "details"} onClick={() => toggle("details")}>
        <span className="mc-object-name">{count === 1 ? parts.map((text, i) =>
          <span key={i}>{i > 0 && " · "}{text}</span>) : title}</span>
      </Action>
      <Action icon={IconContextInjectionOutlineRegular} label={tr("引用到对话","Add to chat")} disabled={!reference} onClick={reference} />
      {c.canMeasure &&
        <Action icon={Ruler} label={tr("测量","Measure")} pressed={c.panel === "measure"} onClick={() => toggle("measure")} />}
      {count < 2 && (!!c.fields.length || count === 1 && c.outputPicked && c.project.design.featureModel) &&
        <Action icon={IconSlidersTwoOutlineRegular} label={tr("调整尺寸","Adjust dimensions")} onClick={() => c.open("parameters")} />}
      <ToolMenu label={tr("更多","More")} actions={[
        c.outputPicked && { id: "annotation", label: tr("添加标注","Annotate"), selected: c.panel === "annotation", disabled: !reference, run: () => toggle("annotation") },
        c.pair && { id: "fit", label: tr("装配检查","Fit check"), run: () => c.open("fit") },
        c.pair && c.model.assembly && { id: "mates", label: tr("配合与运动","Mates and motion"), run: () => commands("assembly") },
        part && { id: "parent", label: tr("选中整个零件","Select whole part"), run: () => c.update({ focused: selected.id }) },
        { id: "properties", label: tr("对象属性","Object properties"), run: () => commands("properties") },
        { id: "isolate", label: view.isolate === selected.id ? tr("退出隔离","End isolation") : tr("隔离","Isolate"), disabled: c.locked, run: () => c.isolate(selected) },
        { id: "hide", label: tr("隐藏","Hide"), disabled: c.locked, run: () => c.hide(selected) },
        selected.source && { id: "edit", label: tr("编辑特征","Edit feature"), run: () => part ? c.open("details") : commands("history", selected.source.id) },
      ]} />
    </>}
    <Action icon={IconCloseOutlineRegular} label={selected ? tr("清除选择","Clear selection") : tr("退出选择","Exit selection")}
      onClick={selected ? clear : exit} />
  </div>;
}

function Fit({ canvas: c }) {
  const names = new Map(c.objects.map(o => [o.partId, o.name]));
  const { tr, fit } = c;
  const assembly = c.model.assembly;
  const path = id => assembly?.instances.find(i => i.partId === id)?.path;
  function linked(m, from, to) {
    const belongs = (id, slot) => slot && [...m.path, slot].every((s, i) => path(id)?.[i] === s);
    return belongs(from, m.parent) && belongs(to, m.child) || belongs(to, m.parent) && belongs(from, m.child);
  }
  if (!fit) return <StateDot state="ongoing" />;
  if (fit.error) return <div role="alert">{fit.error}</div>;
  return fit.items.map(item => <div className="mc-command-stack" key={JSON.stringify([item.from, item.to])}>
    <div className="mc-canvas-pair">
      <span>{names.get(item.from) ?? item.from} · {names.get(item.to) ?? item.to}</span>
      <span>{item.relation === "interference" ? tr("干涉 ","Interference ") + fmt(item.interferenceVolume) + " mm³"
        : item.relation === "contact" ? tr("接触","Contact") : fmt(item.distance) + " mm"}</span>
    </div>
    {c.project.design.relationships?.filter(r => [item.from, item.to].every(id =>
      r.endpoints.some(e => e.entity.id === id))).map(r => <div className="mc-canvas-pair" key={r.id}>
        <span>{r.name ?? r.id}</span><span>{mateLabel(r.kind.slice("assembly.".length), tr)}</span>
      </div>)}
    {assembly?.mates?.filter(m => linked(m, item.from, item.to)).map(m =>
      <div className="mc-canvas-pair" key={JSON.stringify([m.path, m.id])}>
        <span>{m.id}</span><span>{mateLabel(m.kind, tr)}</span>
      </div>)}
  </div>);
}

function ObjectList({ canvas: c, commands, selectObject }) {
  const { tr, view } = c;
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState(() => new Set(["intermediate"]));
  const term = query.trim().toLowerCase();
  const result = c.objects.filter(o => [o.name, o.properties.code, o.properties.material].join(" ").toLowerCase().includes(term));
  const parts = result.filter(o => o.ref === c.model.output);
  const other = result.filter(o => o.ref !== c.model.output);
  async function focus(o, properties) {
    const context = await c.update({ focused: o.id, isolate: view.isolate ? o.id : null, visibility: { [o.id]: true } });
    if (!context) return;
    if (properties) commands("properties");
    else selectObject();
  }
  function row(o) {
    const name = [o.properties.code, o.name, o.properties.reference && tr("参照", "Reference")].filter(Boolean).join(" · ");
    const isolated = view.isolate === o.id;
    return <div className="mc-canvas-line mc-part-row" key={o.id} data-hidden={!o.visible || undefined}>
      <Button variant="ghost" size="sm" aria-pressed={c.selected?.id === o.id} disabled={c.locked} onClick={() => focus(o, false)}>
        <span className="mc-object-name" title={[name, o.properties.material].filter(Boolean).join(" · ")}>{name}</span>
      </Button>
      <Action icon={o.visible ? IconEyeOutlineRegular : IconEyeOffOutlineRegular}
        label={(o.visible ? tr("隐藏","Hide") : tr("显示","Show")) + " · " + name} disabled={c.locked} onClick={() => c.hide(o)} />
      <ToolMenu label={tr("更多","More") + " · " + name} actions={[
        { id: "isolate", label: isolated ? tr("退出隔离","End isolation") : tr("隔离","Isolate"), disabled: c.locked, run: () => c.isolate(o) },
        { id: "properties", label: tr("对象属性","Object properties"), disabled: c.locked, run: () => focus(o, true) },
      ]} />
    </div>;
  }
  function group(key, title, items) {
    if (!items.length) return null;
    const open = !collapsed.has(key);
    return <DisclosureRow key={key} expandable expandOnRowClick open={open} title={title + " · " + items.length}
      onToggle={() => {
        const next = new Set(collapsed);
        if (open) next.add(key); else next.delete(key);
        setCollapsed(next);
      }}>
      <div className="mc-parts-group">{items.map(row)}</div>
    </DisclosureRow>;
  }
  const groups = c.model.components ?? [];
  return <>
    <Input placeholder={tr("搜索名称、代号或材料","Search name, code or material")} value={query} onChange={e => setQuery(e.target.value)} />
    <div className="mc-parts">
      {parts.filter(o => !groups.some(g => g.id === o.component)).map(row)}
      {groups.map(g => group("component:" + g.id, g.name, parts.filter(o => o.component === g.id)))}
      {group("intermediate", tr("已显示的中间对象","Visible intermediate objects"), other)}
    </div>
  </>;
}

export function CanvasPanel({ canvas: c, commands, selectObject }) {
  const { tr, panel } = c;
  const title = { details: c.selected?.name, objects: tr("零件树","Parts tree"),
    fit: tr("装配检查","Fit check") }[panel];
  if (!title) return null;
  return <section className="mc-panel mc-parameter-panel mc-canvas-panel" aria-label={title}>
    <header className="mc-view-header">
      <strong>{title}</strong><span className="mc-parameter-version" />
      {panel === "objects" && <Action icon={IconRefreshOutlineRegular} label={tr("恢复显示","Restore visibility")}
        disabled={c.locked} onClick={c.restore} />}
      <Action icon={IconCloseOutlineRegular} label={tr("关闭","Close")} onClick={() => c.open(null)} />
    </header>
    <div className="mc-panel-scroll mc-canvas-list" key={panel}>
      {panel === "fit" && <Fit canvas={c} />}
      {panel === "details" && <>
        <GeometryDetails canvas={c} />
        {c.tracing && <StateDot state="ongoing" />}
        {c.trace?.error && <div role="alert">{c.trace.error}</div>}
        {c.trace?.status === "ambiguous" && <small>{tr("多个可能的来源","Multiple possible origins")}</small>}
        {c.trace?.status === "unresolved" && <small>{tr("未定位到来源特征","Source feature unresolved")}</small>}
        {!!c.trace?.dimensions?.length && <Button variant="outline" size="sm" className="mc-command-row"
          onClick={() => c.open("parameters")}><span>{tr("调整尺寸", "Adjust dimensions")}</span>
          <small>{c.trace.instance ? tr("实例 ", "Instance ") + (c.trace.instance.index + 1) + " / " + c.trace.instance.count :
            c.trace.sketch?.curve.id ?? c.trace.features.find(f => f.id === c.trace.dimensions[0].id)?.name}</small></Button>}
        {!c.tracing && !!c.related.size && <strong>{c.matched.length ? tr("关联尺寸","Related dimensions") : tr("零件尺寸","Part dimensions")}</strong>}
        {!c.tracing && c.fields.filter(f => c.related.has(f.id)).map(field =>
          <Button variant="ghost" size="sm" className="mc-command-row" key={field.id}
            onClick={() => c.open("parameters", field.id)}><span>{field.title}</span>
            <small>{field.options?.find(o => o.value === field.value)?.label?.[c.language] ??
              (typeof field.value === "boolean" ? field.value ? tr("开","On") : tr("关","Off") : field.value)} {field.unit}</small></Button>)}
        {!!c.trace?.regions?.length && <>
          <strong>{tr("关联区域", "Related regions")}</strong>
          {c.trace.regions.map(r => <Button key={r.uid} variant="ghost" size="sm" className="mc-command-row"
            onClick={() => commands("history", r.featureId)}><span>{r.name}</span>
            <small>{r.count} · {r.area != null ? fmt(r.area) + " mm²" : fmt(r.length) + " mm"}</small></Button>)}
        </>}
        {!!c.trace?.features?.length && <>
          <strong>{tr("关联特征","Related features")}</strong>
          {c.trace.features.map(f => <Button key={f.id} variant="ghost" size="sm" className="mc-command-row"
            onClick={() => commands("history", f.id)}><span>{f.name}</span><small>{f.label[c.language]}</small></Button>)}
        </>}
        <Button variant="outline" size="sm" onClick={() => commands("properties")}>{tr("对象属性","Object properties")}</Button>
      </>}
      {panel === "objects" && <ObjectList canvas={c} commands={commands} selectObject={selectObject} />}
    </div>
  </section>;
}
