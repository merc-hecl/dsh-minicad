import React, { useState } from "react";
import { Button, Tooltip, StateDot, IconCloseOutlineRegular,
  IconEyeOutlineRegular, IconEyeOffOutlineRegular, IconBranchOutlineRegular, IconLayersOutlineRegular,
  DisclosureRow, IconRefreshOutlineRegular,
  IconEditOutlineRegular, IconSlidersTwoOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import { ToolMenu } from "./tool-menu.jsx";
import { PluginIcon } from "./plugin-icon.jsx";
import { ChangeReview } from "./change-review.jsx";
const fmt = n => Number(n.toFixed(4));
const vector = v => v.map(fmt).join(", ");

function GeometryDetails({ canvas: { tr, geometry, measured, selected } }) {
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
  return <div className="mc-object-properties"><dl>{rows.filter(([, value]) => value != null).map(([label, value]) =>
    <React.Fragment key={label}><dt>{label}</dt><dd>{value}</dd></React.Fragment>)}</dl></div>;
}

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

function geometryName(c, part) {
  const { tr, geometry } = c;
  if (geometry?.hole) return tr("孔壁","Bore");
  if (geometry?.type === "plane") return tr("平面","Plane");
  if (geometry?.type === "cylinder") return tr("圆柱面","Cylinder");
  if (geometry?.type === "circle") return tr("圆边","Circular edge");
  return part.kind === "faces" ? tr("面","Face") : tr("边","Edge");
}

export function CanvasBar({ canvas: c, commands, reference, referenceReady, measure }) {
  const { tr, project, selected, targets, view } = c;
  const visibilityChanged = view.isolate || view.objects.some(o => !o.selection && view.shown.includes(o.id) !== o.visible);
  if (!selected && !visibilityChanged && c.pickMode === "auto") return null;
  const canRefer = targets.length > 0 && targets.length === view.selection.length && !c.preview;
  const pair = c.pair;
  const part = view.selection[0];
  const title = view.selection.length > 1 ? view.selection.length + tr(" 项选择"," selected") :
    [part && geometryName(c, part),
      c.geometry?.radius != null && ["cylinder", "circle", "sphere"].includes(c.geometry.type) && "Ø" + fmt(c.geometry.radius * 2) + " mm",
      selected?.name, !part && selected?.properties.material].filter(Boolean).join(" · ");
  const modes = [["auto",tr("自动选择","Auto select")], ["part",tr("选择零件","Pick parts")], ["face",tr("选择面与边","Pick faces and edges")]];
  return <div className="mc-canvas-bar mc-panel">
    {selected && <>
      {(canRefer || !part && !c.preview) && <Button size="sm" variant="primary" disabled={c.locked || !referenceReady}
        icon={<PluginIcon size={15} />} onClick={() => reference(targets, part ? undefined : selected.id)}>
        {tr("让 AI 修改","Edit with AI")}</Button>}
      <Action icon={IconLayersOutlineRegular} label={title} pressed={c.panel === "details"} onClick={() => c.open(c.panel === "details" ? null : "details")}>
        <span className="mc-object-name">{title}</span>
      </Action>
      {pair && project.design.parts?.length > 1 && <Action label={tr("装配检查","Fit check")} onClick={() => c.open("fit")}>{tr("配合","Fit")}</Action>}
      {(c.related.size > 0 || !project.design.featureModel && c.fields.length > 0) && view.selection.length < 2 && <Action icon={IconSlidersTwoOutlineRegular} label={tr("调整尺寸","Adjust dimensions")}
        pressed={c.panel === "parameters"} onClick={() => c.open(c.panel === "parameters" ? null : "parameters")}>{tr("调整","Adjust")}</Action>}
      {!part && c.measured && <Action label={tr("包围盒尺寸","Bounding dimensions")} pressed={c.panel === "measure"}
        onClick={() => c.open(c.panel === "measure" ? null : "measure")}>{tr("测量","Measure")}</Action>}
      {canRefer && targets.length <= 2 && <Action label={tr("测量","Measure")} onClick={() => measure(targets)}>{tr("测量","Measure")}</Action>}
    </>}
    {visibilityChanged && <Action icon={IconRefreshOutlineRegular} label={tr("恢复显示","Restore visibility")} onClick={c.restore} />}
    <ToolMenu label={tr("选择与操作","Selection and actions")} active={c.pickMode !== "auto"} actions={[
      selected && { id: "details", label: tr("对象属性","Object properties"), run: () => c.open("details") },
      selected && part && { id: "parent", label: tr("选中整个零件","Select whole part"), run: () => c.update({ focused: selected.id }) },
      selected && { id: "isolate", label: view.isolate === selected.id ? tr("退出隔离","End isolation") : tr("隔离","Isolate"), disabled: c.locked, run: () => c.isolate(selected) },
      selected && { id: "hide", label: tr("隐藏","Hide"), disabled: c.locked, run: () => c.hide(selected) },
      selected?.source && { id: "edit", label: tr("编辑特征","Edit feature"), run: () => part ? c.open("details") : commands("features") },
      { id: "catalog", label: tr("CAD 命令","CAD commands"), run: () => commands("catalog") },
      ...modes.map(([id,label]) => ({ id, label, selected: c.pickMode === id, run: () => c.setPickMode(id) })),
    ]} />
    {selected && <Action icon={IconCloseOutlineRegular} label={tr("清除选择","Clear selection")} onClick={() => { c.open(null); c.update({ selection: [] }); }} />}
  </div>;
}

function Fit({ canvas: c }) {
  const names = new Map(c.objects.map(o => [o.partId, o.name]));
  const { tr, fit } = c;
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
        <span>{r.name ?? r.id}</span><span>{r.kind}</span>
      </div>)}
  </div>);
}

function ObjectList({ canvas: c, commands }) {
  const { tr } = c;
  const [expanded, setExpanded] = useState(false);
  const other = c.objects.filter(o => o.ref !== c.model.output);
  const render = o => <div className="mc-canvas-line" key={o.id}>
    <Button variant="ghost" size="sm" aria-pressed={c.view.active === o.id} disabled={c.locked}
      onClick={() => c.update({ focused: o.id, isolate: c.view.isolate ? o.id : null, visibility: { [o.id]: true } })}>
      <span className="mc-object-name" title={o.properties.material}>{o.properties.code && o.properties.code + " · "}{o.name}</span></Button>
    {o.source && <Action icon={IconEditOutlineRegular} label={tr("关联特征","Related features")} onClick={async () => {
      await c.update({ focused: o.id, isolate: null, visibility: { [o.id]: true } });
      commands("features");
    }} />}
    <ObjectTools canvas={c} object={o} />
  </div>;
  return <>
    {c.objects.filter(o => o.ref === c.model.output).map(render)}
    {!!other.length && <DisclosureRow expandable expandOnRowClick open={expanded} onToggle={() => setExpanded(!expanded)}
      title={tr("已显示的中间对象","Visible intermediate objects") + " · " + other.length}>
      <div className="mc-canvas-list">{other.map(render)}</div>
    </DisclosureRow>}
  </>;
}

export function CanvasPanel({ canvas: c, commands }) {
  const { tr, panel } = c;
  const title = { details: c.selected?.name, objects: tr("对象","Objects"),
    measure: tr("包围盒尺寸","Bounding dimensions"), fit: tr("装配检查","Fit check"),
    review: tr("修改结果","Changes") + " · v" + c.project.head }[panel];
  if (!title) return null;
  return <section className="mc-panel mc-parameter-panel mc-canvas-panel" aria-label={title}>
    <header className="mc-view-header">
      <strong>{title}</strong><span className="mc-parameter-version" />
      <Action icon={IconCloseOutlineRegular} label={tr("关闭","Close")} onClick={() => c.open(null)} />
    </header>
    <div className="mc-panel-scroll mc-canvas-list" key={panel}>
      {panel === "fit" && <Fit canvas={c} />}
      {panel === "review" && <ChangeReview review={c.project.design.review} validation={c.project.design.validation} tr={tr}
        language={c.language} onFeature={id => commands("features", id)} onPart={id => {
          const part = c.objects.find(o => o.partId === id);
          if (part) c.update({ focused: part.id, isolate: null, visibility: { [part.id]: true } });
        }} />}
      {panel === "measure" && c.measured?.size.map((length,i) => <div key={i} className="mc-canvas-pair">
        <span>{"XYZ"[i]}</span><span>{fmt(length)} mm</span>
      </div>)}
      {panel === "details" && <>
        <GeometryDetails canvas={c} />
        {c.tracing && <StateDot state="ongoing" />}
        {c.trace?.error && <div role="alert">{c.trace.error}</div>}
        {c.trace?.status === "ambiguous" && <small>{tr("多个可能的来源","Multiple possible origins")}</small>}
        {c.trace?.status === "unresolved" && <small>{tr("未定位到来源特征","Source feature unresolved")}</small>}
        {!c.tracing && !!c.related.size && <strong>{c.matched.length ? tr("关联尺寸","Related dimensions") : tr("零件尺寸","Part dimensions")}</strong>}
        {!c.tracing && c.fields.filter(f => c.related.has(f.id)).map(field =>
          <Button variant="ghost" size="sm" className="mc-command-row" key={field.id}
            onClick={() => c.open("parameters", field.id)}><span>{field.title}</span>
            <small>{field.options?.find(o => o.value === field.value)?.label?.[c.language] ??
              (typeof field.value === "boolean" ? field.value ? tr("开","On") : tr("关","Off") : field.value)} {field.unit}</small></Button>)}
        {!!c.trace?.features?.length && <>
          <strong>{tr("关联特征","Related features")}</strong>
          {c.trace.features.map(f => <Button key={f.id} variant="ghost" size="sm" className="mc-command-row"
            onClick={() => commands("features", f.id)}><span>{f.name}</span><small>{f.label[c.language]}</small></Button>)}
        </>}
        <Button variant="outline" size="sm" onClick={() => commands("features")}>{tr("模型结构","Model structure")}</Button>
      </>}
      {panel === "objects" && <>
        <ObjectList canvas={c} commands={commands} />
        <Button size="sm" variant="ghost" onClick={c.restore}>{tr("恢复显示","Restore visibility")}</Button>
        <Button size="sm" variant="outline" icon={<IconBranchOutlineRegular size={14} />}
          onClick={() => commands("features")}>{tr("模型结构","Model structure")} · {c.model.features.length}</Button>
      </>}
    </div>
  </section>;
}
