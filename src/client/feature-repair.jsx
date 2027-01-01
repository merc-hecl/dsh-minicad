import React, { useState } from "react";
import { Button, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import { fields, title, Picker, issueLabel } from "./command-fields.jsx";

function choiceLabel(choice, tr) {
  const { kind, name, index, center, operations } = choice;
  const label = {
    source: tr("改用特征", "Use feature"), move: tr("前移特征", "Move before"),
    parameter: tr("改绑参数", "Bind parameter"), restore: tr("恢复参数", "Restore parameter"),
    member: tr("改用实例", "Use instance"), transfer: tr("转移独立尺寸至实例", "Transfer overrides to instance"),
    inherit: tr("恢复继承", "Restore inheritance"),
    region: tr("整个区域", "Entire region") + " × " + choice.count,
    geometry: operations[0].value?.kind === "edges" ? tr("边", "Edge") : tr("面", "Face"),
  }[kind];
  return [label, name, index != null && "#" + (index + 1),
    choice.area != null && Number(choice.area.toFixed(3)) + " mm²",
    choice.length != null && Number(choice.length.toFixed(3)) + " mm",
    center?.map(v => Number(v.toFixed(3))).join(", ")].filter(Boolean).join(" · ");
}

export function FeatureRepair({ issue, model, tr, locked, onPreview }) {
  const [choice, setChoice] = useState("0");
  const [value, setValue] = useState("");
  const [scope, setScope] = useState(null);
  const { input, causes, choices, dimensions, affected } = issue;
  const fieldName = key => tr(fields[key] ?? key, fields[key] ? title(key) : key);
  const targets = choices.length ? choices.map(c => choiceLabel(c, tr)) :
    dimensions.map(d => [fieldName(d.field), Number(d.value.toFixed(4)), d.unit].filter(v => v != null).join(" "));
  const items = targets.map((label, index) => ({ id: String(index), label }));
  const current = dimensions[Number(choice)];
  const single = scope === "instance" || scope === null && current?.overridden;
  const name = input && [fieldName(input.field), ...input.path.map(p => typeof p === "number" ? "#" + (p + 1) : p),
    input.ref ?? input.parameter].filter(Boolean).join(" · ");
  const sources = causes.map(key => {
    const id = key.slice(key.indexOf(":") + 1);
    return key.startsWith("feature:") ? model?.features.find(f => f.id === id)?.name ?? id : id;
  });
  function preview() {
    if (choices.length) return onPreview(choices[Number(choice)].operations);
    const { id, field, instance } = current;
    onPreview([{ op: "set_dimension", id, field, ...(instance && single && { instance }), value: Number(value) }]);
  }
  return <div className="mc-feature-repair">
    <strong>{[issue.name, name, issue.memberIndex != null && "#" + (issue.memberIndex + 1)].filter(Boolean).join(" · ")}</strong>
    {issue.mate && <small>{[issue.mate.mateIds?.join(", ") ?? issue.mate.mateId, issue.mate.member ?? issue.mate.child,
      issue.mate.datum?.face != null && tr("面 ", "Face ") + (issue.mate.datum.face + 1),
      issue.mate.limits && [issue.mate.limits.min, issue.mate.limits.max].join(" – ")].filter(Boolean).join(" · ")}</small>}
    {!!issue.issues?.length && <small>{issue.issues.map(item => issueLabel(item, tr)).join(" · ")}</small>}
    {!!issue.fields?.length && <small>{tr("待检查输入", "Inputs to check")} · {issue.fields.map(fieldName).join(", ")}</small>}
    {!!issue.related?.length && <small>{tr("关联输入", "Related inputs")} · {issue.related.map(fieldName).join(", ")}</small>}
    {issue.topology && <small>{{
      split: tr("几何已分裂", "Geometry split"), merged: tr("几何已合并", "Geometry merged"),
      missing: tr("引用已消失", "Reference missing"), ambiguous: tr("多个匹配项", "Multiple matches"),
    }[issue.topology.reason]} · {issue.topology.ref}</small>}
    {!!sources.length && <small>{tr("上游修改", "Upstream edits")} · {sources.join(", ")}</small>}
    {!!affected.length && <small>{tr("受影响的特征", "Affected features")} · {affected.map(f => f.name).join(", ")}</small>}
    {issue.thickness != null && <small>{tr("局部厚度", "Local thickness")} · {Number(issue.thickness.toFixed(4))} mm</small>}
    {!!items.length && onPreview && <>
      <Picker value={choice} items={items} disabled={locked} onChange={id => { setChoice(id); setValue(""); setScope(null); }} />
      {current?.instance && <Picker value={single ? "instance" : "group"} disabled={locked} onChange={setScope}
        items={[{ id: "instance", label: tr("本实例", "Instance") }, { id: "group", label: tr("整组", "Group") }]} />}
      {current && <Input type="number" step="any" placeholder={tr("新尺寸", "New dimension")} disabled={locked}
        aria-label={fieldName(current.field)} value={value} onChange={e => setValue(e.target.value)} />}
      <Button type="button" size="sm" variant="outline" disabled={locked || !!current && (!value || !Number.isFinite(Number(value)))}
        onClick={preview}>{tr("预览修复", "Preview repair")}</Button>
    </>}
  </div>;
}
