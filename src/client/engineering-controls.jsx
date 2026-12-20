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
    ["code", tr("代号", "Code"), object.properties.code ?? ""],
    ["material", tr("材料", "Material"), object.properties.material ?? ""],
  ];
  const [values, setValues] = useState(() => Object.fromEntries(fields.map(([key, , value]) => [key, value])));
  const changes = fields.filter(([key, , value]) => value !== values[key].trim());
  const features = model?.features.filter(f => object.featureIds.includes(f.id)) ?? [];
  const parameters = model?.parameters.filter(p => object.parameterIds.includes(p.id)) ?? [];
  return <div className="mc-command-stack">
    {fields.map(([key, label]) => <label className="mc-command-field" key={key}>
      <span>{label}</span>
      <Input aria-label={label} value={values[key]} onChange={e => setValues({ ...values, [key]: e.target.value })} />
    </label>)}
    <Button size="sm" variant="outline" disabled={locked || !values.name.trim() || !changes.length}
      onClick={() => run({ operations: [{ op: "properties", object: object.id,
        properties: Object.fromEntries(changes.map(([key]) => [key, values[key].trim() || null])) }] },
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

export function ParameterTools({ parameter, target, request, run, tr, language }) {
  const { id, constraints = {}, definition } = parameter;
  const [min, setMin] = useState(String(constraints.min ?? ""));
  const [max, setMax] = useState(String(constraints.max ?? ""));
  const [integer, setInteger] = useState(!!constraints.integer);
  const [unit, setUnit] = useState(parameter.unit ?? "");
  const [samples, setSamples] = useState("");
  const [items, setItems] = useState([]);
  const [impact, setImpact] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const numbers = samples.trim().split(/[,，\s]+/).map(Number);
  const limits = { ...constraints, integer, min: min.trim() ? Number(min) : undefined, max: max.trim() ? Number(max) : undefined };
  const invalid = [limits.min, limits.max].some(x => x != null && !Number.isFinite(x)) || limits.min > limits.max;
  async function read(method) {
    setError("");
    setBusy(true);
    try {
      if (method === "graph") {
        const graph = await request(method, { ...target, revision: target.expectedRevision, root: "parameter:" + id });
        setImpact(graph.nodes.filter(node => graph.downstream.includes(node.key) && node.kind !== "object" &&
          (node.kind !== "part" || graph.dependentParts.includes(node.id))));
      } else {
        const result = await request(method, { ...target, cases: numbers.map(value => ({ id: String(value), parameters: { [id]: value } })) });
        setItems(result.items);
      }
    } catch (failure) { setError(failure.localized?.[language] ?? failure.message); }
    finally { setBusy(false); }
  }
  return <>
    <Section title={tr("单位与约束", "Units and constraints")}>
      <div className="mc-command-field"><span>{tr("单位", "Unit")}</span><Input value={unit} onChange={e => setUnit(e.target.value)} /></div>
      <div className="mc-command-field"><span>≥</span><Input value={min} onChange={e => setMin(e.target.value)} /></div>
      <div className="mc-command-field"><span>≤</span><Input value={max} onChange={e => setMax(e.target.value)} /></div>
      <Switch label={tr("整数", "Integer")} checked={integer} onChange={setInteger} />
      <div className="mc-command-actions">
        <Button size="sm" variant="outline" disabled={invalid || busy} onClick={() => run({ operations: [
          { op: "set_parameter", id, value: definition, unit: unit.trim(), constraints: limits },
        ] }, tr("参数属性", "Parameter properties") + " · " + id)}>{tr("保存属性", "Save properties")}</Button>
      </div>
    </Section>
    <Section title={tr("依赖与试算", "Dependencies and trials")}>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => read("graph")}>{tr("依赖项", "Dependencies")}</Button>
      {impact.map(item => <span key={item.key}>{item.name}</span>)}
      {Number.isFinite(definition) && <>
        <Input placeholder={tr("参数值序列", "Parameter values")} value={samples} onChange={e => { setSamples(e.target.value); setItems([]); }} />
        <Button size="sm" variant="outline" disabled={busy || !samples.trim() || !numbers.every(Number.isFinite)}
          onClick={() => read("evaluate")}>{tr("批量试算", "Evaluate batch")}</Button>
        {items.map(item => <span key={item.index}>{item.id} · {item.error
          ? item.error.message?.[language] ?? item.error.code
          : Number(item.metrics.volume.toFixed(4)) + " mm³"}</span>)}
      </>}
      {error && <div role="alert">{error}</div>}
    </Section>
  </>;
}
