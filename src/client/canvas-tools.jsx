import React, { useEffect, useRef, useState } from "react";
import { Button, Input, Tooltip, StateDot, IconCheckOutlineRegular, IconCloseOutlineRegular,
  IconEyeOutlineRegular, IconEyeOffOutlineRegular, IconBranchOutlineRegular, IconLayersOutlineRegular,
  IconPinFillRegular, IconPinOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular,
  IconEditOutlineRegular, IconSlidersTwoOutlineRegular, IconSparkleRegular, IconChevronRightOutlineRegular,
  IconChevronLeftOutlineRegular, SegmentedControl } from "@deepseek-ai/dsh-client-ui-primitives";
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

export function CanvasModes({ canvas: c, commands }) {
  const { tr, job } = c;
  return <div className="mc-canvas-modes mc-panel">
    <SegmentedControl id="mc-canvas-select" label={tr("选择模式","Selection")}
      value={c.pickMode} onChange={mode => { c.setPickMode(mode); c.update({ selection: [] }); }}
      options={[{ value: "part", label: tr("零件","Part") }, { value: "face", label: tr("面与边","Faces & edges") }]} />
    {!!c.fields.length && <Action icon={IconSlidersTwoOutlineRegular} label={tr("尺寸标注","Dimensions")}
      pressed={c.labels} onClick={() => c.setLabels(!c.labels)} />}
    {!job && <Action icon={IconBranchOutlineRegular} label={tr("特征历史","Features")} onClick={() => commands("features")} />}
    {job && <Action icon={IconSparkleRegular} label={job.title} pressed={c.panel === "review"}
      onClick={() => c.open(c.panel === "review" ? null : "review")}>
      {c.before ? tr("修改前","Before") : c.preview ? tr("预览中","Preview") : tr("提案","Proposal")}</Action>}
  </div>;
}

export function CanvasBar({ canvas: c, commands, reference, measure }) {
  const { tr, project, job, selected, targets, view } = c;
  const hidden = c.objects.some(o => !o.visible) || view.isolate;
  const canRefer = targets.length && targets.length === view.selection.length && !c.preview;
  return <div className="mc-canvas-bar mc-panel">
    {job && <Action label={job.title} onClick={() => c.open("review")}>
      <span className="mc-object-name">{job.title}</span></Action>}
    <Action icon={IconLayersOutlineRegular} label={tr("对象","Objects")} pressed={c.panel === "objects"}
      onClick={() => c.open(c.panel === "objects" ? null : "objects")}>
      <span className="mc-object-name">{selected?.name ?? tr("对象","Objects")}</span></Action>
    {selected && <>
      <ObjectTools canvas={c} object={selected} />
      {!!canRefer && <Action label={tr("引用到对话","Add to chat")} onClick={() => reference(targets)}>{tr("引用","Cite")}</Action>}
      {!job && selected.source && <Action icon={IconEditOutlineRegular} label={tr("编辑特征","Edit feature")} onClick={() => commands("features", selected.source.id)} />}
      {!!canRefer && targets.length <= 2 && <Action label={tr("测量","Measure")} onClick={() => measure(targets)}>{tr("测量","Measure")}</Action>}
      <Action icon={IconCloseOutlineRegular} label={tr("清除选择","Clear selection")} onClick={() => c.update({ selection: [] })} />
    </>}
    {hidden && <Action icon={IconRefreshOutlineRegular} label={tr("恢复显示","Restore visibility")} onClick={c.restore} />}
    {!!c.fields.length && <Action icon={IconSlidersTwoOutlineRegular} label={tr("驱动参数","Parameters")} pressed={c.panel === "parameters"}
      onClick={() => c.open(c.panel === "parameters" ? null : "parameters")}>{!selected && tr("参数","Parameters")}</Action>}
    {project.design.parts?.length > 1 && <Action label={tr("装配检查","Fit check")} pressed={c.panel === "fit"}
      onClick={() => c.open(c.panel === "fit" ? job ? "review" : null : "fit")}>{tr("配合","Fit")}</Action>}
    {!job && <>
      <Action icon={IconPlusOutlineRegular} label={tr("添加命令","Add command")} onClick={() => commands("catalog")} />
      <Action icon={IconChevronLeftOutlineRegular} label={tr("撤销","Undo")} disabled={c.locked || !project.canUndo} onClick={() => c.travel("undo")} />
      <Action icon={IconChevronRightOutlineRegular} label={tr("重做","Redo")} disabled={c.locked || !project.canRedo} onClick={() => c.travel("redo")} />
    </>}
    {(c.loading || c.loadingScene) && <StateDot state="ongoing" />}
  </div>;
}

function Parameter({ field, canvas: c }) {
  const { tr, before, values, job } = c;
  const value = values[field.id] ?? field.value;
  const [text, setText] = useState(String(value));
  const input = useRef(null);
  const disabled = c.locked || before || field.locked;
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
    <Action icon={field.locked ? IconPinFillRegular : IconPinOutlineRegular} pressed={field.locked}
      label={field.locked ? tr("解锁","Unlock") : tr("锁定当前版本值","Lock saved value")}
      disabled={c.locked || before} onClick={() => c.lock(field)} />
    <span title={field.id}>{field.label}{field.unit && " · " + field.unit}
      {value !== field.value && <small>{field.value} → {value}</small>}</span>
    {job && value !== field.value && <Action icon={IconRefreshOutlineRegular} label={tr("恢复原值","Reset")}
      onClick={() => c.edit(field,field.value)} disabled={disabled} />}
    <div className="mc-canvas-step">
      <Button variant="ghost" size="sm" disabled={disabled || lower >= value} onClick={() => c.edit(field,lower)}>−</Button>
      <Input ref={input} type="number" step={field.integer ? 1 : "any"} {...inputBounds(field)}
        aria-label={field.label} aria-invalid={invalid || undefined} disabled={disabled}
        value={before ? String(field.value) : text} onChange={e => setText(e.target.value)} onBlur={commit}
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

function Review({ canvas: c }) {
  const { tr, model, options, job, before, current } = c;
  const result = current?.result;
  const modified = result ? model.parameters.filter(p => !Number.isFinite(p.definition) && p.value !== result.values[p.id]) : [];
  return <>
    <strong>{job.title}</strong>
    {options.map(option => {
      const active = JSON.stringify(job.draft) === JSON.stringify(option.values);
      const original = job.options.find(o => JSON.stringify(o.values) === JSON.stringify(option.values));
      const summary = Object.entries(option.values).map(([id,value]) => {
        const field = c.fields.find(f => f.id === id);
        return field.label + " " + value + field.unit;
      }).join(" · ");
      return <Button key={JSON.stringify(option.values)} className="mc-canvas-choice" variant="outline"
        disabled={c.locked} aria-pressed={active} onClick={() => c.change(option.values)}>
        <span>{option.label}<small>{summary}{original && " · " + volume(original.metrics.volume)}</small></span><IconChevronRightOutlineRegular size={14} />
      </Button>;
    })}
    <SegmentedControl id="mc-proposal-version" label={tr("提案对比","Compare proposal")}
      options={[{ value: "base", label: tr("修改前","Before") }, { value: "draft", label: tr("提案","Proposed") }]}
      value={before ? "base" : "draft"} onChange={value => c.setBefore(value === "base")} />
    {c.fields.filter(f => f.pending).map(f => <Parameter key={f.id} field={f} canvas={c} />)}
    <Button size="sm" variant="ghost" onClick={() => c.open("parameters")}>{tr("全部参数","All parameters")}</Button>
    {c.loading && <StateDot state="ongoing" />}
    {c.error && <div role="alert">{c.error}</div>}
    {result && <>
      <strong>{tr("联动结果","Impact")}</strong>
      <div className="mc-canvas-pair">{tr("体积","Volume")}<span>{volume(c.project.design.metrics.volume)} → {volume(result.metrics.volume)}</span></div>
      {modified.map(p => <div key={p.id} className="mc-canvas-pair"><span>{p.id}</span>
        <span>{p.value} → {result.values[p.id]}</span></div>)}
      {result.parts?.length > 1 && <Button variant="outline" size="sm" onClick={() => c.open("fit")}>{tr("装配检查","Fit check")}</Button>}
    </>}
  </>;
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
  const { tr, panel, job, project } = c;
  const [search, setSearch] = useState("");
  const title = { parameters: tr("驱动参数","Parameters"), objects: tr("对象","Objects"),
    review: tr("设计提案","Proposal"), fit: tr("装配检查","Fit check") }[panel];
  if (!panel || panel === "review" && !job) return null;
  const fields = c.fields.filter(f => (f.label + " " + f.id).toLowerCase().includes(search.trim().toLowerCase()));
  return <section className="mc-panel mc-parameter-panel mc-canvas-panel" aria-label={title}>
    <header className="mc-view-header">
      {job && panel !== "review" && <Action icon={IconChevronLeftOutlineRegular} label={tr("返回提案","Back to proposal")} onClick={() => c.open("review")} />}
      <strong>{title}</strong><span className="mc-parameter-version">v{project.head}</span>
      <Action icon={IconCloseOutlineRegular} label={tr("关闭","Close")} onClick={() => c.open(null)} />
    </header>
    {panel === "parameters" && <div className="mc-canvas-line">
      <Input value={search} placeholder={tr("搜索参数","Search parameters")} onChange={e => setSearch(e.target.value)} />
      <Action pressed={c.labels} label={tr("画布标注","Canvas labels")} onClick={() => c.setLabels(!c.labels)}>{tr("标注","Labels")}</Action>
    </div>}
    <div className="mc-panel-scroll mc-canvas-list" key={panel}>
      {panel === "review" && <Review canvas={c} />}
      {panel === "fit" && <Fit canvas={c} />}
      {panel === "parameters" && <>
        {fields.map(field => <Parameter key={field.id} field={field} canvas={c} />)}
        {!job && <Button variant="outline" size="sm" onClick={() => commands("parameters")}>{tr("参数与表达式","Parameters and expressions")}</Button>}
      </>}
      {panel === "objects" && <>
        {c.objects.map(o => <div className="mc-canvas-line" key={o.id}>
          <Button variant="ghost" size="sm" aria-pressed={c.view.active === o.id} disabled={c.locked}
            onClick={() => c.update({ focused: o.id, isolate: c.view.isolate ? o.id : null, visibility: { [o.id]: true } })}>
            <span className="mc-object-name">{o.name}</span></Button>
          {!job && o.source && <Action icon={IconEditOutlineRegular} label={tr("编辑特征","Edit feature")} onClick={() => commands("features", o.source.id)} />}
          <ObjectTools canvas={c} object={o} />
        </div>)}
        <Button size="sm" variant="ghost" onClick={c.restore}>{tr("恢复显示","Restore visibility")}</Button>
        {!job && <Button size="sm" variant="outline" icon={<IconBranchOutlineRegular size={14} />}
          onClick={() => commands("features")}>{tr("特征历史","Feature history")} · {c.model.features.length}</Button>}
      </>}
    </div>
    {panel === "review" && <footer className="mc-canvas-line">
      <span>{Object.keys(job.draft).length} {tr("项变更","changes")}</span>
      <Button variant="ghost" size="sm" disabled={c.locked} onClick={c.dismiss}>{tr("放弃","Discard")}</Button>
      <Button variant="primary" size="sm" icon={<IconCheckOutlineRegular size={15} />}
        disabled={c.locked || c.before || !c.preview} onClick={c.apply}>{tr("应用","Apply")}</Button>
    </footer>}
  </section>;
}
