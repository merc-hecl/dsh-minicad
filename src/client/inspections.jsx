import React, { useState } from "react";
import { Button, Input } from "@deepseek-ai/dsh-client-ui-primitives";

const number = n => Number(n.toPrecision(8));
const showUnit = unit => ({ mm3: "mm³", mm2: "mm²", deg: "°", count: "" })[unit] ?? unit;

export function InspectionResults({ items, tr, language, remove }) {
  const status = { passed: tr("通过", "Passed"), failed: tr("超限", "Out of range"), unresolved: tr("待复核", "Needs review") };
  return items?.map(item => {
    const { id, check, min, max } = item;
    const name = check.name ?? id;
    const unit = showUnit(item.unit);
    const range = min == null ? "≤ " + max : max == null ? "≥ " + min : min + " – " + max;
    return <div className="mc-check" key={id} data-status={item.status}>
      <div className="mc-canvas-pair"><strong>{name}</strong><span>{status[item.status]}</span></div>
      {item.error ? <span>{item.error[language]}</span> : <div className="mc-canvas-pair">
        <span>{number(item.value)} {unit}</span><span>{range} {unit}</span>
      </div>}
      {check.basis && <small>{check.basis}</small>}
      {remove && <Button variant="ghost" size="sm" aria-label={tr("删除", "Remove") + " · " + name}
        onClick={() => remove(id, name)}>{tr("删除", "Remove")}</Button>}
    </div>;
  });
}

export function Inspections({ project, run, tr, Picker, language }) {
  const { inspection, parts = [] } = project.design;
  const [kind, setKind] = useState("x");
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const [min, setMin] = useState(""), [max, setMax] = useState("");
  const [basis, setBasis] = useState(""), [note, setNote] = useState("");
  const [name, setName] = useState("");
  const members = parts.map(p => ({ id: p.id, label: p.name }));
  const pair = kind === "interference_volume" || kind === "clearance";
  const subject = pair ? members : [{ id: "", label: tr("整体", "Overall") }, ...members];
  const labels = { x: "X · mm", y: "Y · mm", z: "Z · mm", volume: tr("体积", "Volume") + " · mm³",
    ...(members.length > 1 ? { clearance: tr("间隙", "Clearance") + " · mm",
      interference_volume: tr("干涉体积", "Interference volume") + " · mm³" } : {}) };
  const limits = { ...(min.length && { min: Number(min) }), ...(max.length && { max: Number(max) }) };
  const valid = (!pair || first && second && first !== second) && Object.keys(limits).length > 0 &&
    Object.values(limits).every(Number.isFinite) && !(limits.min > limits.max);
  function save() {
    const measurement = pair ? { kind, from: first, to: second } : {
      ...(kind === "volume" ? { kind } : { kind: "size", axis: kind }),
      ...(first && { target: { part: first, one: true } }),
    };
    const label = id => subject.find(p => p.id === id)?.label;
    const title = name.trim() || [label(first), pair && label(second), labels[kind]].filter(Boolean).join(" · ");
    const check = { name: title, measurement, ...limits, ...(basis.trim() && { basis: basis.trim() }) };
    run({ operations: [{ op: "set_check", id: crypto.randomUUID(), check }] }, tr("添加检查", "Add check") + " · " + title);
  }
  return <div className="mc-command-stack">
    <InspectionResults items={inspection?.items} tr={tr} language={language}
      remove={(id, title) => run({ operations: [{ op: "remove_check", id }] }, tr("删除检查", "Remove check") + " · " + title)} />
    <strong>{tr("新建检查", "New check")}</strong>
    <Picker items={Object.entries(labels).map(([id, label]) => ({ id, label }))} value={kind} onChange={setKind} />
    {!!parts.length && <Picker items={subject} value={first} label={tr("零件 A", "Part A")}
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
