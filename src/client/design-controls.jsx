import { sourceFeature } from "./canvas-model.js";
import { dependenciesOf } from "../shared/design.js";
import React, { useState } from "react";
import { Button, DisclosureRow, IconFolderOpenRegular, IconFolderCloseRegular, Input, Switch } from "@deepseek-ai/dsh-client-ui-primitives";

const types = {
  Part: "实体", Mesh: "网格", Edge: "曲线", Wire: "线框", Face: "面", Shell: "曲面",
  Sketch: "草图", Point: "基准点", Axis: "基准轴", Plane: "基准面", Frame: "坐标系",
};

export function DesignTree({ components, features, view, openFeature, update, run, tr, locked, commandName }) {
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [intermediate, setIntermediate] = useState(false);
  const term = query.trim().toLowerCase();
  const object = view.objects.find(o => o.id === (view.focused ?? view.selection[0]?.object));
  const source = object && sourceFeature(object, new Map(features.map(f => [f.id,f])));
  const history = source && !showAll && !term ? new Set([source.id, ...dependenciesOf({ features },source.id).upstream]) : null;
  const matches = feature => {
    if (history) return history.has(feature.id);
    return !term || [feature.name, feature.id, feature.command, commandName(feature.command),
      ...feature.dependencies.parameters].join(" ").toLowerCase().includes(term);
  };
  const [collapsed, setCollapsed] = useState([]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  function create() {
    let n = components.length;
    while (components.some(c => c.id === "c" + n)) n++;
    run({ operations: [{ op: "component", id: "c" + n, name: name.trim() }] }, name.trim());
  }
  function renderObject(obj) {
    const visible = view.shown.includes(obj.id);
    const isolated = view.isolate === obj.id;
    return <div key={obj.id} className="mc-object-row">
      <Button size="sm" variant="ghost" aria-pressed={obj.id === view.active} disabled={locked}
        onClick={() => update({ focused: obj.id, component: obj.component, selection: [], isolate: null, visibility: { [obj.id]: true } })}>
        <span>{obj.name} · {tr(types[obj.type], obj.type)}</span>
      </Button>
      <Button size="sm" variant="ghost" disabled={locked} aria-pressed={isolated}
        onClick={() => update({ isolate: isolated ? null : obj.id })}>{isolated ? tr("退出隔离", "Show all") : tr("隔离", "Isolate")}</Button>
      <Switch checked={visible} disabled={locked} label={tr("显示", "Show") + " " + obj.name}
        onChange={value => update({ isolate: null, visibility: { [obj.id]: value } })} />
    </div>;
  }
  return <div className="mc-design-tree">
    <div className="mc-tree-search">
      <Input placeholder={tr("搜索特征或参数","Search features or parameters")} value={query} onChange={e => setQuery(e.target.value)} />
      <div className="mc-command-actions">
        {source && !term && <Button size="sm" variant="ghost" aria-pressed={!showAll} onClick={() => setShowAll(!showAll)}>
          {tr("所选零件","Selected part")}</Button>}
        <Button size="sm" variant="ghost" aria-pressed={intermediate} onClick={() => setIntermediate(!intermediate)}>
          {tr("中间对象","Intermediate objects")}</Button>
      </div>
    </div>
    {components.map(c => {
      const open = !!term || !collapsed.includes(c.id);
      const contents = features.filter(f => f.component === c.id && matches(f));
      if (!contents.length && (term || history)) return null;
      return <DisclosureRow key={c.id} open={open} expandable expandOnRowClick title={c.name}
        icon={open ? <IconFolderOpenRegular /> : <IconFolderCloseRegular />}
        onToggle={() => setCollapsed(open ? [...collapsed, c.id] : collapsed.filter(id => id !== c.id))}>
        <div className="mc-tree-group">
          <div className="mc-command-actions">
            <Button size="sm" variant="ghost" disabled={locked || view.component === c.id}
              onClick={() => update({ component: c.id, selection: [], active: view.objects.find(o => o.component === c.id && view.shown.includes(o.id))?.id ?? null })}>{view.component === c.id ? tr("当前组件", "Active component") : tr("激活组件", "Activate")}</Button>
            {!contents.length && c.id !== "root" && <Button size="sm" variant="ghost" disabled={locked}
              onClick={() => run({ operations: [{ op: "remove_component", id: c.id }] }, tr("删除组件", "Delete component"))}>{tr("删除", "Delete")}</Button>}
          </div>
          {c.id === "root" && view.objects.filter(o => o.ref === "base").map(renderObject)}
          {contents.map(item => <div key={item.id} className="mc-tree-feature">
            <Button className="mc-command-row" size="sm" variant="ghost" disabled={locked} aria-pressed={view.editing === item.id}
              onClick={() => openFeature(item)}>
              <span>{item.name} · {item.id}{item.deferred ? tr(" · 未重建", " · Deferred") : item.suppressed ? tr(" · 已抑制", " · Suppressed") :
                item.blockedBy.length ? tr(" · 已阻塞", " · Blocked") : ""}</span>
              <small>{commandName(item.command)}</small>
            </Button>
            {view.objects.filter(obj => !obj.selection && obj.ref === item.id && (obj.visible || intermediate || view.shown.includes(obj.id))).map(renderObject)}
          </div>)}
        </div>
      </DisclosureRow>;
    })}
    {!!features.length && <div className="mc-command-actions">
      {creating && <Input placeholder={tr("组件名", "Component name")} value={name} onChange={e => setName(e.target.value)} />}
      <Button size="sm" variant="outline" disabled={locked || creating && !name.trim()}
        onClick={() => creating ? create() : setCreating(true)}>{tr("新建组件", "New component")}</Button>
      {creating && <Button size="sm" variant="ghost" onClick={() => setCreating(false)}>{tr("取消", "Cancel")}</Button>}
    </div>}
  </div>;
}

export function ObjectProperties({ view, scene, features, openFeature, tr, update }) {
  const active = view.objects.find(obj => obj.id === view.active);
  if (!active) return null;
  const object = scene?.ranges.find(obj => obj.id === active.id);
  const feature = features.find(f => f.id === active.ref);
  const vector = values => values.map(v => Number(v.toFixed(4))).join(", ") + " mm";
  return <div className="mc-object-properties">
    <Button size="sm" variant="ghost" className="mc-command-row" disabled={!feature} onClick={() => openFeature(feature)}>
      <span>{active.name}</span><small>{tr(types[active.type], active.type)}</small>
    </Button>
    {object && <dl>
      <dt>{tr("中心", "Center")}</dt><dd>{vector(object.center)}</dd>
      <dt>{tr("包围盒", "Bounds")}</dt><dd>{vector(object.size)}</dd>
      <dt>{tr("面", "Faces")}</dt><dd>{object.faceCount}</dd>
      <dt>{tr("边", "Edges")}</dt><dd>{object.edgeCount}</dd>
    </dl>}
    {!!view.selection.length && <div className="mc-command-actions">
      {view.selection.map((pick, index) =>
        <Button variant="outline" size="sm" key={index} onClick={() => update({ selection: view.selection.filter(p => p !== pick) })}>
          {pick.ref} · {pick.kind === "faces" ? "F" : "E"}-{pick.index + 1} ×
        </Button>)}
    </div>}
  </div>;
}

export function ModelingBar({ project, workspace, locked, run, tr, actions, choose, label, states, navigate }) {
  return <div role="toolbar" aria-label={tr("建模", "Modeling")} className="mc-modeling-bar mc-panel">
    {["undo", "redo"].map((method, i) => {
      const text = i ? tr("重做", "Redo") : tr("撤销", "Undo");
      return <Button key={method} size="sm" variant="ghost" disabled={locked || !(i ? project.canRedo : project.canUndo)}
        onClick={() => run({}, text, method)}>{text}</Button>;
    })}
    <Button size="sm" variant="ghost" disabled={locked} onClick={() => navigate("catalog")}>{tr("命令", "Commands")}</Button>
    {actions.map(item => <Button key={item.id} size="sm" variant="ghost" disabled={locked || !states.get(item.id).available}
      onClick={() => choose(item)}>{label(item)}</Button>)}
    <Button size="sm" variant="ghost" aria-pressed={workspace.snapping}
      onClick={() => workspace.setSnapping(!workspace.snapping)}>{tr("捕捉", "Snap")}</Button>
  </div>;
}

export function Timeline({ model, editing, openFeature, run, locked, tr }) {
  const cursor = model?.rollback;
  const [selected, setSelected] = useState(cursor ?? model?.output);
  const marker = editing?.id ?? selected;
  if (!model?.features.length) return null;
  return <div className="mc-timeline mc-panel" aria-label={tr("特征时间线", "Feature timeline")}>
    <div className="mc-timeline-steps">
      {model.features.map((f, i) => <Button size="sm" variant="ghost" key={f.id} disabled={locked}
        data-deferred={f.deferred || f.suppressed || undefined} aria-pressed={f.id === marker}
        aria-current={cursor === f.id ? "step" : undefined}
        onClick={() => { setSelected(f.id); openFeature(f); }}>{i + 1} · {f.name}</Button>)}
    </div>
    <Button size="sm" variant="outline" disabled={locked || !marker || marker === "base" || marker === cursor}
      onClick={() => run({ operations: [{ op: "roll", id: marker }] }, tr("回滚", "Roll back") + " · " + marker)}>{tr("回滚", "Roll back")}</Button>
    {cursor && <Button size="sm" variant="primary" disabled={locked}
      onClick={() => run({ operations: [{ op: "roll" }] }, tr("恢复时间线", "Resume timeline"))}>{tr("恢复", "Resume")}</Button>}
  </div>;
}
