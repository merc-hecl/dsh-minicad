import React, { useState } from "react";
import { Button, DisclosureRow, Input, Switch } from "@deepseek-ai/dsh-client-ui-primitives";

function Section({ title, children }) {
  const [open, setOpen] = useState(false);
  return <DisclosureRow expandable expandOnRowClick title={title} open={open} onToggle={() => setOpen(!open)}>
    <div className="mc-command-stack">{children}</div>
  </DisclosureRow>;
}

export function ObjectMetadata({ model, object, run, tr, openFeature, locked, controls, adjustDimensions, openParameter, language }) {
  const fields = [
    ["name", tr("名称", "Name"), object.name],
    ...(object.definition ? [] : [
      ["code", tr("代号", "Code"), object.properties.code ?? ""],
      ["material", tr("材料", "Material"), object.properties.material ?? ""],
    ]),
  ];
  const [values, setValues] = useState(() => Object.fromEntries(fields.map(([key, , value]) => [key, value])));
  const [reference, setReference] = useState(!!object.properties.reference);
  const changes = Object.fromEntries(fields.filter(([key, , value]) => value !== values[key].trim())
    .map(([key]) => [key, values[key].trim() || null]));
  if (reference !== !!object.properties.reference) changes.reference = reference;
  const features = model?.features.filter(f => object.featureIds.includes(f.id)) ?? [];
  const parameters = model?.parameters.filter(p => object.parameterIds.includes(p.id)) ?? [];
  return <div className="mc-command-stack">
    {object.definition && <small>{[object.properties.code, object.properties.material, object.path.join(" / ")].filter(Boolean).join(" · ")}</small>}
    {fields.map(([key, label]) => <label className="mc-command-field" key={key}>
      <span>{label}</span>
      <Input aria-label={label} value={values[key]} onChange={e => setValues({ ...values, [key]: e.target.value })} />
    </label>)}
    {object.type === "Part" && <div className="mc-canvas-pair">
      <span>{tr("参照件", "Reference part")}</span>
      <Switch label={tr("参照件", "Reference part")} checked={reference} disabled={locked} onChange={setReference} />
    </div>}
    <Button size="sm" variant="outline" disabled={locked || !values.name.trim() || !Object.keys(changes).length}
      onClick={() => run({ operations: [{ op: "properties", object: object.id, properties: changes }] },
      tr("对象属性", "Object properties") + " · " + values.name)}>{tr("保存属性", "Save properties")}</Button>
    {controls.filter(f => f.parameterIds.some(id => object.parameterIds.includes(id))).map(f =>
      <Button key={f.id} variant="ghost" size="sm" className="mc-command-row" onClick={() => adjustDimensions(f.id)}>
        <span>{f.label[language]}</span><small>{f.options?.find(option => option.value === f.value)?.label[language] ?? f.value} {f.unit}</small>
      </Button>)}
    {!!(features.length || parameters.length) && <Section title={tr("关联特征和参数", "Related features and parameters")}>
      {features.map(f => <Button key={f.id} size="sm" variant="ghost" disabled={locked} onClick={() => openFeature(f)}>{f.name}</Button>)}
      {parameters.map(p => <Button key={p.id} size="sm" variant="ghost" onClick={() => openParameter(p)}>
        {p.id} = {p.value} {p.unit}
      </Button>)}
    </Section>}
  </div>;
}

export function ParameterTools({ parameter, basis, target, request, run, tr, language }) {
  const { id, definition } = parameter;
  const [unit, setUnit] = useState(parameter.unit ?? "");
  const [source, setSource] = useState(basis);
  const [samples, setSamples] = useState("");
  const [report, setReport] = useState("");
  const [saved, setSaved] = useState(null);
  const [items, setItems] = useState([]);
  const [impact, setImpact] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const numbers = samples.trim().split(/[,，\s]+/).map(Number);
  async function read(method) {
    setError("");
    setBusy(true);
    try {
      if (method === "graph") {
        const graph = await request(method, { ...target, revision: target.expectedRevision, root: "parameter:" + id });
        setImpact(graph.nodes.filter(node => graph.downstream.includes(node.key) && node.kind !== "object" &&
          (node.kind !== "part" || graph.dependentParts.includes(node.id))));
      } else {
        setSaved(null);
        const result = await request(method, { ...target, ...(report.trim() && { report: report.trim() }),
          cases: numbers.map(value => ({ id: String(value), parameters: { [id]: value } })) });
        setItems(result.items);
        setSaved(result.report);
      }
    } catch (failure) { setError(failure.localized?.[language] ?? failure.message); }
    finally { setBusy(false); }
  }
  return <>
    <div className="mc-command-actions">
      <Input aria-label={tr("尺寸依据", "Dimension source")} placeholder={tr("尺寸依据", "Dimension source")}
        value={source} onChange={e => setSource(e.target.value)} />
      <Button size="sm" variant="outline" disabled={busy || source.trim() === basis} onClick={() => run({ operations: [
        { op: "properties", object: parameter.uid, properties: { basis: source.trim() || null } },
      ] }, tr("尺寸依据", "Dimension source") + " · " + id)}>{tr("保存依据", "Save source")}</Button>
    </div>
    <div className="mc-command-actions">
      <Input aria-label={tr("单位", "Unit")} placeholder={tr("单位", "Unit")} value={unit} onChange={e => setUnit(e.target.value)} />
      <Button size="sm" variant="outline" disabled={busy || unit.trim() === (parameter.unit ?? "")} onClick={() => run({ operations: [
        { op: "set_parameter", id, value: definition, unit: unit.trim() },
      ] }, tr("参数单位", "Parameter unit") + " · " + id)}>{tr("保存单位", "Save unit")}</Button>
    </div>
    <Section title={tr("依赖与试算", "Dependencies and trials")}>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => read("graph")}>{tr("依赖项", "Dependencies")}</Button>
      {impact.map(item => <span key={item.key}>{item.name}</span>)}
      {Number.isFinite(definition) && <>
        <Input placeholder={tr("参数值序列", "Parameter values")} value={samples} disabled={busy}
          onChange={e => { setSamples(e.target.value); setItems([]); setSaved(null); }} />
        <Input placeholder={tr("报告名称（可选）", "Report name (optional)")} value={report} disabled={busy}
          onChange={e => { setReport(e.target.value); setSaved(null); }} />
        <Button size="sm" variant="outline" disabled={busy || !samples.trim() || !numbers.every(Number.isFinite)}
          onClick={() => read("evaluate")}>{report.trim() ? tr("试算并保存报告", "Evaluate and save") : tr("批量试算", "Evaluate batch")}</Button>
        {saved && <span role="status">{tr("已保存", "Saved")} · {saved.name} · v{saved.revision}</span>}
        {items.map(item => <div key={item.index} className="mc-canvas-pair"><span>{item.id}</span>
          <span>{item.error ? item.error.message?.[language] ?? item.error.code : <>
            {Number.isFinite(item.metrics.volume) && Number(item.metrics.volume.toFixed(4)) + " mm³ "}
            {item.inspection?.items.filter(i => i.status !== "passed").map(i => i.id).join(", ")}
            {{ passed: tr("通过", "Passed"), review: tr("待复核", "Review"), failed: tr("未通过", "Failed"),
              errors: tr("计算失败", "Error") }[item.status]}
          </>}</span></div>)}
      </>}
      {error && <div role="alert">{error}</div>}
    </Section>
  </>;
}
