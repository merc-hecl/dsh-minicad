import React, { useState } from "react";
import { Button, DisclosureRow, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import { Picker } from "./command-fields.jsx";
import { Mates, Mobility } from "./mates.jsx";

function definitions(features) {
  return features.filter(f => f.output === "Part" || f.command === "assembly.compose" && f.output)
    .map(f => ({ id: f.id, label: f.name === f.id ? f.id : f.name + " · " + f.id }));
}

export function MemberFields({ members = [], features, change, tr }) {
  const [open, setOpen] = useState(null);
  const items = definitions(features);
  function add(ref) {
    let n = 1;
    while (members.some(m => m.id === ref + "-" + n)) n++;
    const id = ref + "-" + n;
    change([...members, { id, ref }]);
    setOpen(id);
  }
  return <div className="mc-command-stack">
    {members.map(item => {
      const edit = patch => change(members.map(m => m === item ? { ...item, ...patch } : m));
      const title = item.name || item.id;
      return <DisclosureRow key={item.id} expandable expandOnRowClick open={open === item.id}
        title={title + " · " + (items.find(f => f.id === item.ref)?.label ?? item.ref)}
        onToggle={() => setOpen(open === item.id ? null : item.id)}>
        <div className="mc-command-stack">
          <Input aria-label={tr("实例名称", "Instance name")} placeholder={item.id} value={item.name ?? ""}
            onChange={e => edit({ name: e.target.value })} />
          <Picker items={items} value={item.ref} label={item.ref} onChange={ref => edit({ ref })} />
          {[["translation", tr("位移", "Translation"), "mm"], ["rotation", tr("旋转", "Rotation"), "°"]].map(([key, label, unit]) =>
            <label className="mc-command-field" key={key}>
              <span>{label} · XYZ ({unit})</span>
              <Input aria-label={label} placeholder="0, 0, 0" value={item[key] ?? ""} onChange={e => edit({ [key]: e.target.value })} />
            </label>)}
          <Button variant="ghost" size="sm" onClick={() => change(members.filter(m => m !== item))}>{tr("移除实例", "Remove instance")}</Button>
        </div>
      </DisclosureRow>;
    })}
    <Picker items={items} label={tr("添加实例", "Add instance")} onChange={add} />
  </div>;
}

function Definition({ info, model, tr, preview, openFeature }) {
  const [code, setCode] = useState(info.code);
  const [material, setMaterial] = useState(info.material ?? "");
  const feature = model.features.find(f => f.id === info.id);
  const changes = {};
  if (code.trim() !== info.code) changes.code = code.trim();
  if (material.trim() !== (info.material ?? "")) changes.material = material.trim() || null;
  function apply() {
    const operations = [{ op: "properties", object: "feature:" + info.id, properties: changes }];
    const source = feature.outputs[0].uid;
    const overrides = Object.keys(changes).filter(k => model.properties[source]?.[k] != null);
    if (info.kind === "part" && overrides.length)
      operations.push({ op: "properties", object: source, properties: Object.fromEntries(overrides.map(k => [k, null])) });
    preview(operations, tr("修改定义属性", "Change definition properties"));
  }
  return <div className="mc-command-stack">
    <div className="mc-canvas-pair"><strong>{info.name}</strong><span>{tr("使用次数", "Uses")} · {info.quantity + info.references}</span></div>
    {info.external?.map(source => <Button key={source.id} variant="ghost" size="sm" className="mc-command-row"
      onClick={() => openFeature(model.features.find(f => f.id === source.id))}>
      <span>{tr("外部引用", "External source")}</span><small>{source.file}</small>
    </Button>)}
    <label className="mc-command-field"><span>{tr("件号", "Part number")}</span>
      <Input aria-label={tr("件号", "Part number")} value={code} onChange={e => setCode(e.target.value)} />
    </label>
    {info.kind === "part" && <label className="mc-command-field"><span>{tr("材料", "Material")}</span>
      <Input aria-label={tr("材料", "Material")} value={material} onChange={e => setMaterial(e.target.value)} />
    </label>}
    <div className="mc-command-actions">
      <Button size="sm" variant="outline" onClick={() => openFeature(feature)}>{tr("编辑定义", "Edit definition")}</Button>
      <Button size="sm" variant="outline" disabled={!code.trim() || !Object.keys(changes).length}
        onClick={apply}>{tr("预览属性修改", "Preview properties")}</Button>
    </div>
  </div>;
}

function Slot({ instance, model, preview, tr, update, view, openFeature }) {
  const { owner, member, ref, partId } = instance;
  const parent = model.features.findIndex(f => f.id === owner);
  const items = definitions(model.features.slice(0, parent)).filter(f => f.id !== ref);
  const [target, setTarget] = useState(null);
  const [code, setCode] = useState("");
  let n = model.features.length + 1;
  while (model.features.some(f => f.id === "f" + n)) n++;
  const scope = model.assembly.instances.filter(i => i.owner === owner && i.member === member).length;
  const isolated = view.isolate === partId;
  return <div className="mc-command-stack">
    <div className="mc-command-actions">
      <Button size="sm" variant="ghost" onClick={() => openFeature(model.features[parent])}>{tr("编辑位置", "Edit placement")}</Button>
      {partId && <Button size="sm" variant="ghost" aria-pressed={isolated}
        onClick={() => update({ isolate: isolated ? null : partId, focused: partId, selection: [] })}>
        {isolated ? tr("退出隔离", "Show all") : tr("隔离", "Isolate")}</Button>}
    </div>
    <small>{tr("所属装配", "Parent assembly")} · {model.features[parent].name} · {tr("影响实例", "Affected instances")} × {scope}</small>
    {!!items.length && <div className="mc-assembly-action">
      <Picker items={items} value={target} label={tr("替换为", "Replace with")} onChange={setTarget} />
      <Button variant="outline" size="sm" disabled={!target} onClick={() => preview([{ op: "replace_member", id: owner, member, ref: target }],
        tr("替换实例", "Replace member"))}>{tr("预览替换", "Preview swap")}</Button>
    </div>}
    <div className="mc-assembly-action">
      <Input value={code} placeholder={tr("新件号", "New part number")} onChange={e => setCode(e.target.value)} />
      <Button variant="outline" size="sm" disabled={!code.trim()} onClick={() =>
        preview([{ op: "make_independent", id: owner, member, code: code.trim(), newId: "f" + n }],
          tr("设为独立件", "Make independent"))}>{tr("预览独立件", "Preview copy")}</Button>
    </div>
  </div>;
}

export function AssemblyPanel({ model, view, update, tr, run, openFeature, create, motion }) {
  const assembly = model?.assembly;
  const focus = view.focused ?? view.selection[0]?.object;
  const selected = assembly?.instances.find(i => i.partId && i.partId === focus);
  const [open, setOpen] = useState(selected && JSON.stringify(selected.path));
  const groups = model?.features.filter(f => f.command === "assembly.compose" && f.output && f.id !== assembly?.root) ?? [];
  const preview = (operations, summary) => run({ operations, commit: false, scene: true }, summary, "execute", "edit");
  const actions = { model, tr, preview, openFeature };
  const root = assembly?.definitions[0];
  return <div className="mc-command-stack">
    <div className="mc-command-actions">
      <Button variant="outline" size="sm" onClick={() => create("assembly.part")}>{tr("定义零件", "Define part")}</Button>
      <Button variant="outline" size="sm" disabled={!definitions(model?.features ?? []).length}
        onClick={() => create("assembly.compose")}>{tr("新建装配", "New assembly")}</Button>
      {!!groups.length && <Picker label={tr("切换装配", "Show assembly")} items={definitions(groups)}
        onChange={id => preview([{ op: "activate", id }], tr("切换装配", "Show assembly"))} />}
    </div>
    {root && <>
      <Mates model={model} view={view} preview={preview} motion={motion} tr={tr} />
      <Definition info={root} {...actions} />
      <strong>{tr("装配结构", "Assembly tree")}</strong>
      {assembly.instances.map(instance => {
        const key = JSON.stringify(instance.path);
        const info = assembly.definitions.find(d => d.id === instance.ref);
        const title = [instance.name, instance.code, instance.member, instance.reference && tr("参照", "Reference")].filter(Boolean).join(" · ");
        return <div key={key} className="mc-assembly-slot" style={{ paddingInlineStart: Math.min(instance.path.length - 1, 5) * 12 }}>
          <DisclosureRow expandable expandOnRowClick title={title} open={open === key} onToggle={() => setOpen(open === key ? null : key)}>
            <small>{instance.path.join(" / ")}</small>
            <Mobility item={assembly.mobility?.find(m => JSON.stringify(m.path) === key)} tr={tr} />
            <Definition info={info} {...actions} />
            <Slot instance={instance} view={view} update={update} {...actions} />
          </DisclosureRow>
        </div>;
      })}
      <strong>{tr("零件明细表", "Bill of materials")}</strong>
      {assembly.bom.map(row => <div className="mc-canvas-pair" key={row.id}>
        <span>{[row.code, row.name, row.material].filter(Boolean).join(" · ")}</span><strong>× {row.quantity}</strong>
      </div>)}
    </>}
  </div>;
}
