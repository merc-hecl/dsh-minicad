import { sourceFeature } from "./canvas-model.js";
import React, { useLayoutEffect, useRef, useState } from "react";
import { Button, DisclosureRow, IconFolderOpenRegular, IconFolderCloseRegular, Input, Switch } from "@deepseek-ai/dsh-client-ui-primitives";

const types = {
  Part: "实体", Mesh: "网格", Edge: "曲线", Wire: "线框", Face: "面", Shell: "曲面",
  Sketch: "草图", Point: "基准点", Axis: "基准轴", Plane: "基准面", Frame: "坐标系",
};

export function DesignTree({ output, components, features, view, openFeature, update, run, tr, locked, commandName }) {
  const [query, setQuery] = useState("");
  const [structure, setStructure] = useState(!!features.length && !!(view.focused || view.selection.length));
  const [showAll, setShowAll] = useState(false);
  const [intermediate, setIntermediate] = useState(false);
  const term = query.trim().toLowerCase();
  const object = view.objects.find(o => o.id === (view.focused ?? view.selection[0]?.object));
  const source = object && sourceFeature(object, new Map(features.map(f => [f.id,f])));
  const history = source && !showAll && !term ? new Set(object.featureIds) : null;
  const matchesObject = obj => !term || [obj.name, obj.properties.code, obj.properties.material, ...obj.parameterIds]
    .join(" ").toLowerCase().includes(term);
  const matches = feature => {
    if (history) return history.has(feature.id);
    return !term || [feature.name, feature.id, feature.command, commandName(feature.command),
      ...feature.dependencies.parameters].join(" ").toLowerCase().includes(term) ||
      view.objects.some(obj => obj.ref === feature.id && matchesObject(obj));
  };
  const results = view.objects.filter(o => o.ref === output && !o.selection && matchesObject(o));
  const reveal = structure || !!term;
  const [expanded, setExpanded] = useState(() => ["root", ...new Set(features.filter(f => history?.has(f.id)).map(f => f.component))]);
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
        <span>{obj.properties.code && obj.properties.code + " · "}{obj.name} · {tr(types[obj.type], obj.type)}</span>
      </Button>
      <Button size="sm" variant="ghost" disabled={locked} aria-pressed={isolated}
        onClick={() => update({ isolate: isolated ? null : obj.id })}>{isolated ? tr("退出隔离", "Show all") : tr("隔离", "Isolate")}</Button>
      <Switch checked={visible} disabled={locked} label={tr("显示", "Show") + " " + obj.name}
        onChange={value => update({ isolate: null, visibility: { [obj.id]: value } })} />
    </div>;
  }
  return <div className="mc-design-tree">
    <div className="mc-tree-search">
      <Input placeholder={tr("搜索对象、材料、特征或参数","Search objects, materials, features or parameters")} value={query} onChange={e => setQuery(e.target.value)} />
      <div className="mc-command-actions">
        {!!features.length && !term && <Button size="sm" variant="ghost" aria-pressed={structure} onClick={() => setStructure(!structure)}>
          {tr("特征与组件","Features and components")}</Button>}
        {structure && source && !term && <Button size="sm" variant="ghost" aria-pressed={!showAll} onClick={() => setShowAll(!showAll)}>
          {tr("所选零件","Selected part")}</Button>}
        {structure && <Button size="sm" variant="ghost" aria-pressed={intermediate} onClick={() => setIntermediate(!intermediate)}>
          {tr("中间对象","Intermediate objects")}</Button>}
      </div>
    </div>
    {!reveal && results.map(renderObject)}
    {reveal && components.map(c => {
      const open = !!term || expanded.includes(c.id);
      const contents = features.filter(f => f.component === c.id && matches(f));
      const base = c.id === "root" ? view.objects.filter(obj => obj.ref === "base" && matchesObject(obj)) : [];
      if (!contents.length && !base.length && (term || history)) return null;
      return <DisclosureRow key={c.id} open={open} expandable expandOnRowClick title={c.name + " · " + (contents.length + base.length)}
        icon={open ? <IconFolderOpenRegular /> : <IconFolderCloseRegular />}
        onToggle={() => setExpanded(open ? expanded.filter(id => id !== c.id) : [...expanded, c.id])}>
        <div className="mc-tree-group">
          <div className="mc-command-actions">
            <Button size="sm" variant="ghost" disabled={locked || view.component === c.id}
              onClick={() => update({ component: c.id, selection: [], active: view.objects.find(o => o.component === c.id && view.shown.includes(o.id))?.id ?? null })}>{view.component === c.id ? tr("当前组件", "Active component") : tr("激活组件", "Activate")}</Button>
            {!contents.length && c.id !== "root" && <Button size="sm" variant="ghost" disabled={locked}
              onClick={() => run({ operations: [{ op: "remove_component", id: c.id }] }, tr("删除组件", "Delete component"))}>{tr("删除", "Delete")}</Button>}
          </div>
          {base.map(renderObject)}
          {contents.map(item => <div key={item.id} className="mc-tree-feature">
            <Button className="mc-command-row" size="sm" variant="ghost" disabled={locked} aria-pressed={view.editing === item.id}
              onClick={() => openFeature(item)}>
              <span title={item.id}>{item.name}{item.deferred ? tr(" · 未重建", " · Deferred") : item.suppressed ? tr(" · 已抑制", " · Suppressed") :
                item.blockedBy.length ? tr(" · 已阻塞", " · Blocked") : ""}</span>
              <small>{commandName(item.command)}</small>
            </Button>
            {view.objects.filter(obj => !obj.selection && obj.ref === item.id && (term ? matchesObject(obj) : obj.visible || intermediate || view.shown.includes(obj.id))).map(renderObject)}
          </div>)}
        </div>
      </DisclosureRow>;
    })}
    {structure && !!features.length && <div className="mc-command-actions">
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
  const feature = features.find(f => f.id === (active.sourceRef ?? active.ref));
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

export function Timeline({ model, selected, setSelected, openFeature, run, locked, tr }) {
  const cursor = model.rollback;
  const selectedRow = useRef(null);
  useLayoutEffect(() => {
    selectedRow.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  return <div className="mc-timeline" role="group" aria-label={tr("建模步骤", "Modeling steps")}>
    {model.features.map((feature, index) => {
      const current = cursor === feature.id;
      const expanded = selected === feature.id;
      const status = current ? tr("回滚位置", "Rollback point") : feature.deferred ? tr("未重建", "Deferred")
        : feature.suppressed ? tr("已抑制", "Suppressed") : feature.blockedBy.length ? tr("已阻塞", "Blocked") : null;
      return <div key={feature.id} className="mc-tree-feature" ref={expanded ? selectedRow : null}>
        <Button size="sm" variant="ghost" className="mc-command-row" disabled={locked}
          aria-current={current ? "step" : undefined} aria-expanded={expanded}
          onClick={() => setSelected(expanded ? null : feature.id)}>
          <span title={feature.name}>{index + 1} · {feature.name}</span>
          {status && <small>{status}</small>}
        </Button>
        {expanded && <div className="mc-command-actions">
          <Button size="sm" variant="outline" disabled={locked} onClick={() => openFeature(feature)}>
            {tr("编辑特征", "Edit feature")}
          </Button>
          {!current && <Button size="sm" variant="ghost" disabled={locked}
            onClick={() => run({ operations: [{ op: "roll", id: feature.id }] }, tr("回滚到", "Roll back to") + " · " + feature.name)}>
            {tr("回滚到此步", "Roll back here")}
          </Button>}
        </div>}
      </div>;
    })}
  </div>;
}
