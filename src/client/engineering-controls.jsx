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

export function ObjectMeasurements({ design, object, run, tr, Picker, locked }) {
  const [metric, setMetric] = useState("x");
  const model = design.featureModel;
  const output = model?.output ?? "base";
  const isOutput = object.ref === output;
  const [whole, setWhole] = useState(false);
  const [limit, setLimit] = useState("");
  const [lower, setLower] = useState(false);
  const rules = (model?.requirements ?? design.requirements ?? []).filter(rule => {
    if (!rule.target) return isOutput;
    if (rule.status === "unresolved" && isOutput) return true;
    return rule.target === object.id || rule.target === "object:" + object.id ||
      object.partId && rule.target === "part:" + object.partId || rule.target === object.ref;
  });
  const statuses = { failed: tr("超出范围", "Out of range"), unresolved: tr("引用失效", "Unavailable") };
  const metrics = [
    ...["x", "y", "z"].map(axis => ({ id: axis, label: tr("外形尺寸", "Overall size") + " " + axis.toUpperCase(), unit: "mm", measurement: { kind: "size", axis } })),
    { id: "volume", label: tr("体积", "Volume"), unit: "mm³", measurement: { kind: "volume" } },
    { id: "area", label: tr("面积", "Area"), unit: "mm²", measurement: { kind: "area" } },
    { id: "holes", label: tr("孔数", "Holes"), measurement: { kind: "count", entityKind: "holes" } },
    { id: "solids", label: tr("实体数", "Solids"), measurement: { kind: "count", entityKind: "solids" } },
  ];
  const { label: name, unit, measurement } = metrics.find(item => item.id === metric);
  return <Section title={tr("保存的测量", "Saved measurements") + (rules.length ? " · " + rules.length : "")}>
    {rules.map(rule => {
      const result = rule.evidence?.result;
      return <div className="mc-command-stack" key={rule.uid}>
        <strong>{rule.name ?? rule.id}{!rule.target && " · " + tr("模型输出", "Model output")}</strong>
        {statuses[rule.status] && <span>{statuses[rule.status]}</span>}
        {rule.evidence?.error && <span>{rule.evidence.error.message?.zh ? tr(rule.evidence.error.message.zh, rule.evidence.error.message.en) : rule.evidence.error.code}</span>}
        {rule.source && <span>{rule.source}</span>}
        {result && <span>{result.min != null && result.min + " ≤ "}{Number(result.value.toPrecision(8))}{result.max != null && " ≤ " + result.max} {result.unit === "count" ? "" : result.unit}</span>}
        <Button size="sm" variant="ghost" disabled={locked} onClick={() => run({ operations: [{ op: "remove_requirement", id: rule.id }] },
          tr("删除测量", "Remove measurement") + " · " + (rule.name ?? rule.id))}>{tr("删除", "Remove")}</Button>
      </div>;
    })}
    {isOutput && object.item != null && <div className="mc-command-field">
      <Switch label={tr("整个模型", "Whole model")} checked={whole} onChange={setWhole} />
    </div>}
    <Picker items={metrics.map(({ id, label }) => ({ id, label }))} value={metric} onChange={setMetric} />
    <div className="mc-command-field">
      <Button size="sm" variant="outline" onClick={() => setLower(!lower)}>{lower ? "≥" : "≤"}</Button>
      <Input placeholder={tr("可选限值", "Optional limit") + (unit ? " · " + unit : "")} value={limit} onChange={e => setLimit(e.target.value)} />
    </div>
    <Button size="sm" variant="outline" disabled={locked || !Number.isFinite(Number(limit))}
      onClick={() => run({ operations: [{ op: "requirement", id: crypto.randomUUID(), name, target: whole ? undefined : object.id,
        check: { measurement, ...(limit.trim() ? { [lower ? "min" : "max"]: Number(limit) } : {}) } }] }, name)}>
      {tr("保存测量", "Save measurement")}
    </Button>
  </Section>;
}
