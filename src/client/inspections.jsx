import React, { useState } from "react";
import { Button, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import { activeTopology } from "../shared/design.js";

const number = n => Number(n.toPrecision(8));
const showUnit = unit => ({ mm3: "mm³", mm2: "mm²", deg: "°", count: "" })[unit] ?? unit;

export function InspectionResults({ items, tr, language, remove }) {
  const status = { passed: tr("通过", "Passed"), failed: tr("超限", "Out of range"), unresolved: tr("待复核", "Needs review"), error: tr("计算失败", "Calculation failed") };
  return items?.map(item => {
    const { id, check, min, max } = item;
    const name = check.name && check.name !== id && !/^[a-f0-9-]{36}$/.test(id) ? id + " · " + check.name : check.name ?? id;
    const unit = showUnit(item.unit);
    const range = min === max ? "= " + min : min == null ? "≤ " + max : max == null ? "≥ " + min : min + " – " + max;
    return <div className="mc-check" key={id} data-status={item.status}>
      <div className="mc-canvas-pair"><strong>{name}</strong><span>{status[item.status]}</span></div>
      {item.error ? <span>{item.error[language]}</span> : <div className="mc-canvas-pair">
        <span>{number(item.value)} {unit}</span><span>{range} {unit}</span>
      </div>}
      {!!item.deviation && <small>{tr("超限偏差", "Deviation")} · {item.deviation > 0 && "+"}{number(item.deviation)} {unit}</small>}
      {item.parts?.length > 0 && <small>{item.parts.map(p => p.path?.join(" / ") ?? p.name ?? p.id).join(" ↔ ")}</small>}
      {item.relation && <small>{{ contact: tr("接触", "Contact"), separated: tr("正间隙", "Separated"),
        interference: tr("干涉", "Interference") }[item.relation]}</small>}
      {item.count != null && <small>{item.unit === "mm2" ? tr("面数", "Faces") : tr("边数", "Edges")} · {item.count}</small>}
      {check.basis && <small>{check.basis}</small>}
      {remove && <Button variant="ghost" size="sm" aria-label={tr("删除", "Remove") + " · " + name}
        onClick={() => remove(id, name)}>{tr("删除", "Remove")}</Button>}
    </div>;
  });
}

export function Inspections({ project, run, tr, Picker, language, request }) {
  const { parts = [], featureModel } = project.design;
  const [reading, setReading] = useState({});
  const inspection = reading.inspection ?? project.design.inspection;
  const [id, setId] = useState("");
  const [onlyFailed, setOnlyFailed] = useState(false);
  async function recheck() {
    setReading({ busy: true });
    try {
      setReading(await request("inspect", { projectId: project.id, modelFile: project.modelFile, expectedRevision: project.head }));
    } catch (e) { setReading({ error: e.localized?.[language] ?? e.message }); }
  }
  const [kind, setKind] = useState("x");
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const [min, setMin] = useState(""), [max, setMax] = useState("");
  const [basis, setBasis] = useState(""), [note, setNote] = useState("");
  const [name, setName] = useState("");
  const members = parts.map(p => ({ id: p.id, label: p.name }));
  const regions = (featureModel?.features ?? []).flatMap(f => {
    const traces = activeTopology(f).filter(t => t.scope === "region" && t.indices.length && !t.indices.includes(-1) &&
      !t.path.includes(".derivedFrom") && !t.path.includes(".newSince"));
    const targets = traces.some(t => t.path === "selection") ? traces.filter(t => t.path === "selection") : traces;
    return targets.map((t, i) => {
      const area = t.kind === "faces";
      const measurement = { kind: area ? "region_area" : "region_length", featureId: f.id, path: t.path };
      const name = f.name + (targets.length > 1 ? " #" + (i + 1) : "");
      const label = name + " · " + (area ? tr("面", "Faces") : tr("边", "Edges")) + " × " + t.indices.length;
      return { id: f.uid + ":" + t.path, label, name, measurement };
    });
  });
  const pair = kind === "interference_volume" || kind === "clearance";
  const region = kind === "region_area" || kind === "region_length";
  const subject = region ? regions.filter(r => r.measurement.kind === kind) :
    pair ? members : [{ id: "", label: tr("整体", "Overall") }, ...members];
  const target = subject.find(item => item.id === first);
  const labels = { x: "X · mm", y: "Y · mm", z: "Z · mm", volume: tr("体积", "Volume") + " · mm³",
    solids: tr("实体数量", "Solid count"), holes: tr("圆柱孔段数", "Bore segment count"),
    ...(regions.some(r => r.measurement.kind === "region_area") && { region_area: tr("区域面积", "Region area") + " · mm²" }),
    ...(regions.some(r => r.measurement.kind === "region_length") && { region_length: tr("边总长", "Total edge length") + " · mm" }),
    ...(members.length > 1 ? { clearance: tr("间隙", "Clearance") + " · mm",
      interference_volume: tr("干涉体积", "Interference volume") + " · mm³" } : {}) };
  const limits = { ...(min.length && { min: Number(min) }), ...(max.length && { max: Number(max) }) };
  const duplicate = !!id.trim() && inspection?.items.some(i => i.id === id.trim());
  const valid = !duplicate && !!target && (!pair || first && second && first !== second) && Object.keys(limits).length > 0 &&
    Object.values(limits).every(Number.isFinite) && !(limits.min > limits.max);
  function save() {
    const measurement = region ? target.measurement : pair ? { kind, from: first, to: second } :
      ["holes", "solids"].includes(kind) ? { kind: "count", entityKind: kind, ...(first && { selector: { part: first } }) } : {
      ...(kind === "volume" ? { kind } : { kind: "size", axis: kind }),
      ...(first && { target: { part: first, one: true } }),
    };
    const label = id => subject.find(p => p.id === id)?.label;
    const title = name.trim() || [target.name ?? label(first), pair && label(second), labels[kind]].filter(Boolean).join(" · ");
    const check = { name: title, measurement, ...limits, ...(basis.trim() && { basis: basis.trim() }) };
    run({ operations: [{ op: "set_check", id: id.trim() || crypto.randomUUID(), check }] }, tr("添加检查", "Add check") + " · " + title);
  }
  return <div className="mc-command-stack">
    {!!inspection?.items.length && <div className="mc-command-actions">
      <Button variant="outline" size="sm" disabled={reading.busy} onClick={recheck}>{reading.busy ? "…" : tr("重新测量", "Remeasure")}</Button>
      <Button variant="ghost" size="sm" aria-pressed={onlyFailed} onClick={() => setOnlyFailed(!onlyFailed)}>
        {tr("待处理", "Needs attention")} · {inspection.items.filter(i => i.status !== "passed").length}
      </Button>
    </div>}
    {reading.revision && <small>{tr("已复核", "Remeasured")} · v{reading.revision}</small>}
    {reading.error && <div role="alert">{reading.error}</div>}
    <InspectionResults items={inspection?.items.filter(i => !onlyFailed || i.status !== "passed")} tr={tr} language={language}
      remove={(id, title) => run({ operations: [{ op: "remove_check", id }] }, tr("删除检查", "Remove check") + " · " + title)} />
    <strong>{tr("新建检查", "New check")}</strong>
    <Input value={id} placeholder={tr("检查编号", "Check ID")} aria-label={tr("检查编号", "Check ID")} onChange={e => setId(e.target.value)} />
    {duplicate && <small role="alert">{tr("编号重复", "Duplicate ID")}</small>}
    <Picker items={Object.entries(labels).map(([id, label]) => ({ id, label }))} value={kind}
      onChange={id => { setKind(id); setFirst(""); setSecond(""); }} />
    {(region || !!parts.length) && <Picker items={subject} value={first} label={region ? tr("选择区域", "Select region") : tr("零件 A", "Part A")}
      onChange={id => { setFirst(id); if (second === id) setSecond(""); }} />}
    {pair && <Picker items={members.filter(p => p.id !== first)} value={second} label={tr("零件 B", "Part B")} onChange={setSecond} />}
    <div className="mc-command-actions">
      <Input value={min} type="number" step="any" placeholder={tr("下限", "Minimum")} aria-label={tr("下限", "Minimum")} onChange={e => setMin(e.target.value)} />
      <Input value={max} type="number" step="any" placeholder={tr("上限", "Maximum")} aria-label={tr("上限", "Maximum")} onChange={e => setMax(e.target.value)} />
    </div>
    <Input value={name} placeholder={tr("名称", "Name")} aria-label={tr("名称", "Name")} onChange={e => setName(e.target.value)} />
    <Input value={basis} placeholder={tr("依据", "Basis")} aria-label={tr("依据", "Basis")} onChange={e => setBasis(e.target.value)} />
    <Button variant="outline" size="sm" disabled={!valid} onClick={save}>{tr("添加检查", "Add check")}</Button>
    <strong>{tr("实测与反馈", "Measurements and feedback")}</strong>
    {inspection?.feedback.map((entry, index) => <div className="mc-check" key={index}>
      <small>{entry.modelFile} · v{entry.revision}</small><div>{entry.text}</div>
    </div>)}
    <Input value={note} placeholder={tr("实测与反馈", "Measurements and feedback")} aria-label={tr("实测与反馈", "Measurements and feedback")}
      onChange={e => setNote(e.target.value)} />
    <Button variant="outline" size="sm" disabled={!note.trim()} onClick={() =>
      run({ operations: [{ op: "feedback", text: note.trim() }] }, tr("记录反馈", "Record feedback"))}>{tr("记录反馈", "Record feedback")}</Button>
  </div>;
}
