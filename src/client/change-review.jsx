import React, { useState } from "react";
import { InspectionResults } from "./inspections.jsx";
import { DisclosureRow, IconWarningOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";

import { fields, title } from "./command-fields.jsx";

const fmt = n => Number(n.toFixed(4));
const delta = n => (fmt(n) > 0 ? "+" : "") + fmt(n);
const size = values => values.map(fmt).join(" × ") + " mm";

function Row({ label, value, warning }) {
  return <div className="mc-canvas-pair"><span>{warning && <IconWarningOutlineRegular size={14} />} {label}</span><span>{value}</span></div>;
}

function PartChange({ part, tr }) {
  const { before, after, name } = part;
  const shift = before && after && after.center.map((n, i) => n - before.center[i]);
  return <div className="mc-command-stack">
    <strong>{name}</strong>
    {(!before || !after) && <Row label={before ? tr("移除","Removed") : tr("新增","Added")} value={size((after ?? before).size)} />}
    {before && after && <>
      {after.size.map((n, i) => fmt(n) !== fmt(before.size[i]) && <Row key={i} label={"XYZ"[i] + tr(" 尺寸"," size")}
        value={fmt(before.size[i]) + " → " + fmt(n) + " mm"} />)}
      {shift.map((n,i) => !!fmt(n) && <Row key={i} label={"XYZ"[i] + tr(" 中心位移"," center shift")} value={delta(n) + " mm"} />)}
      {!!fmt(after.volume - before.volume) && <Row label={tr("体积变化","Volume change")} value={delta(after.volume - before.volume) + " mm³"} />}
      {before.faceCount !== after.faceCount && <Row label={tr("面数","Faces")} value={before.faceCount + " → " + after.faceCount} />}
    </>}
  </div>;
}

function changeValue(edit, tr) {
  if (edit.op === "set_dimension") {
    if (edit.value === null) return tr("恢复继承", "Restore inheritance");
    return edit.value.parameter ? "=" + edit.value.parameter : String(edit.value);
  }
  const kind = edit.kind === "edges" ? tr("边", "Edge") : edit.kind === "faces" ? tr("面", "Face") : tr("实例", "Instance");
  return [edit.source ?? edit.parameter, edit.index != null && kind + " #" + (edit.index + 1)].filter(Boolean).join(" · ") ||
    tr("修复输入", "Repair input");
}

function location(datum) {
  if (datum.kind === "plane") return "[" + datum.normal.map(fmt).join(", ") + "] · " + fmt(datum.offset) + " mm";
  return "Ø" + fmt(datum.diameter) + " × " + fmt(datum.axialSpan) + " · (" + datum.center.map(fmt).join(", ") + ") mm";
}

function faceLabel({ name, item, index }) {
  return (name ? name + " · " : item != null ? "#" + (item + 1) + " · " : "") + "#" + (index + 1);
}

export function ExternalChanges({ sources, tr }) {
  const statuses = { missing: tr("缺失", "Missing"), added: tr("新增", "Added"), ambiguous: tr("匹配不唯一", "Ambiguous"),
    moved: tr("偏移", "Moved"), changed: tr("尺寸或位置变化", "Size or location changed") };
  return sources?.map(source => <section key={source.id} className="mc-command-stack">
    <strong>{source.name} · {source.writeBack ? tr("回写原件", "Write back") : source.format.toUpperCase()}</strong>
    <Row label={source.file} value={[source.previous, source].filter(Boolean).map(s => s.sha256.slice(0, 8)).join(" → ")} />
    {source.parameters?.map(p => <Row key={p.name} label={p.name} value={(p.from ?? "—") + " → " + (p.to ?? "—")} />)}
    {!!source.affected.length && <Row label={tr("受影响的特征", "Affected features")} value={source.affected.join(", ")} />}
    {source.changes?.map(({ kind, status, from, to, shift }, i) => <div key={i} className="mc-command-stack">
      <Row warning={status !== "added"} label={(kind === "hole" ? tr("孔", "Bore") : tr("平面", "Plane")) + " " + faceLabel(from ?? to)}
        value={statuses[status] + (shift > source.tolerance ? " " + fmt(shift) + " mm" : "")} />
      <small>{[from, to].filter(Boolean).map(location).join(" → ")}</small>
    </div>)}
    {["before", "after"].map(key => !!source.unresolved?.[key].length && <Row key={key} warning
      label={key === "before" ? tr("原件未识别的面", "Unresolved original faces") : tr("新件未识别的面", "Unresolved new faces")}
      value={source.unresolved[key].map(faceLabel).join(", ")} />)}
  </section>);
}

function ChangeReview({ review, validation, tr, language }) {
  if (!review) return null;
  const { parameters, parts, volumeDelta, patterns, rebuilt, reused } = review;
  const local = label => typeof label === "string" ? label : label?.[language];
  const display = (value, label) => local(label) ?? (typeof value === "boolean" ? value ? tr("开","On") : tr("关","Off") :
    typeof value === "number" ? fmt(value) : value);
  const checks = (validation?.results ?? []).map((r, i) => ({
    name: r.name ?? tr("检查 ","Check ") + (i + 1), value: r.value, unit: r.unit, passed: r.passed,
    limit: r.expected != null ? "= " + fmt(r.expected) : [r.min != null && "≥ " + fmt(r.min), r.max != null && "≤ " + fmt(r.max)].filter(Boolean).join(" / "),
  }));
  return <div className="mc-review">
    <ExternalChanges sources={review.external} tr={tr} />
    {review.assembly?.dof != null && <Row label={tr("剩余自由度", "Remaining DOF")} value={review.assembly.dof} />}
    {review.assembly?.changes.map(item => <Row key={JSON.stringify(item.path)} label={item.path.join(" / ")}
      value={item.change === "replaced" ? item.from + " → " + item.to :
        ({ added: tr("新增", "Added"), removed: tr("移除", "Removed"), modified: tr("修改", "Modified") })[item.change] +
          " · " + (item.to ?? item.from)} />)}
    {review.edits?.map((edit, i) => {
      const field = fields[edit.field] ? tr(fields[edit.field], title(edit.field)) : edit.field;
      const path = edit.path?.map(p => typeof p === "number" ? "#" + (p + 1) : p) ?? [];
      const label = [edit.name, field, ...path, edit.memberIndex != null && "#" + (edit.memberIndex + 1)].filter(Boolean).join(" · ");
      return <Row key={i} label={label} value={changeValue(edit, tr)} />;
    })}
    {(review.adjustments ?? parameters).map(p => <Row key={p.id ?? p.key} label={local(p.label) ?? p.id ?? p.key}
      value={display(p.from, p.fromLabel) + " → " + display(p.to, p.toLabel) + (p.unit ? " " + p.unit : "")} />)}
    {review.topology?.map(t => {
      const change = { split: tr("分裂", "Split"), merged: tr("合并", "Merged"),
        reselected: tr("重新选择", "Reselected"), updated: tr("范围变化", "Scope changed") }[t.change];
      const kind = t.kind === "faces" ? tr("面", "Faces") : tr("边", "Edges");
      const measure = t.area != null ? fmt(t.area) + " mm²" : fmt(t.length) + " mm";
      return <Row key={t.uid} label={t.name + " · " + change}
        value={kind + " " + t.from + " → " + t.to + " · " + measure} />;
    })}
    {review.size?.every(Number.isFinite) && <Row label={tr("外形尺寸","Overall size")} value={size(review.size)} />}
    {!parts.length && review.previousSize?.every(Number.isFinite) && review.size?.map((n, i) =>
      fmt(n) !== fmt(review.previousSize[i]) && <Row key={i} label={"XYZ"[i] + tr(" 尺寸"," size")}
        value={fmt(review.previousSize[i]) + " → " + fmt(n) + " mm"} />)}
    {volumeDelta != null && !!fmt(volumeDelta) && <Row label={tr("总体积变化","Total volume change")} value={delta(volumeDelta) + " mm³"} />}
    {parts.length > 0 && <section><strong>{tr("零件变化","Part changes")} · {parts.length}</strong>
      {parts.map(part => <PartChange key={part.id} part={part} tr={tr} />)}</section>}
    {(checks.length > 0 || patterns.length > 0) && <section>
      <strong>{tr("检查结果","Checks")}</strong>
      {checks.map((r, i) => <Row key={i} label={r.name} warning={!r.passed}
        value={[Number.isFinite(r.value) && fmt(r.value) + (r.unit ? " " + r.unit : ""), !r.passed && r.limit, r.passed ? tr("通过","Passed") : tr("未通过","Failed")].filter(Boolean).join(" · ")} />)}
      {patterns.map(p => <div key={p.featureId} className="mc-command-stack">
        <span>{p.name}</span>
        <Row label={tr("相邻孔中心距","Hole pitch")} value={fmt(p.pitch) + " mm"} />
        <Row label={tr("孔口直径","Opening diameter")} value={[...new Set([p.diameter, p.otherDiameter ?? p.diameter])].map(fmt).join(" / ") + " mm"} />
        <Row label={p.clearance < -1e-7 ? tr("孔口重叠","Opening overlap") : tr("孔口间距","Opening gap")}
          value={fmt(Math.abs(p.clearance)) + " mm"} warning={p.clearance < -1e-7} />
      </div>)}
    </section>}
    {review.blocked?.map(f => <Row key={f.id} label={f.name} warning value={tr("阻塞来源 ", "Blocked by ") + f.blockedBy.join(", ")} />)}
    {rebuilt != null && <Row label={tr("建模步骤","Modeling steps")} value={tr("重建 ","Rebuilt ") + rebuilt + tr(" · 复用 "," · Reused ") + reused} />}
  </div>;
}

export function PreviewReview({ preview, tr, language }) {
  const [expanded, setExpanded] = useState(false);
  const review = preview?.review;
  if (!review) return null;
  const count = (preview.validation?.results?.filter(r => !r.passed).length ?? 0) +
    (preview.inspection?.items.filter(item => item.status !== "passed").length ?? 0) +
    review.patterns.filter(p => p.clearance < -1e-7).length + (review.blocked?.length ?? 0) +
    (review.external ?? []).reduce((n, source) => n + (source.changes?.filter(d => d.status !== "added").length ?? 0) +
      (source.unresolved?.before.length ?? 0) + (source.unresolved?.after.length ?? 0), 0);
  const title = [tr("预览结果","Preview"), review.parts.length > 0 && review.parts.length + tr(" 个零件变化"," part changes"),
    count > 0 && count + tr(" 项需关注"," warnings")].filter(Boolean).join(" · ");
  return <div className="mc-panel-scroll mc-preview-results">
    <DisclosureRow expandable expandOnRowClick open={expanded} onToggle={() => setExpanded(!expanded)}
      title={preview.validation?.passed === false ? tr("预览检查未通过","Preview checks failed") : title}>
      <ChangeReview review={review} validation={preview.validation} tr={tr} language={language} />
      <InspectionResults items={preview.inspection?.items} tr={tr} language={language} />
    </DisclosureRow>
  </div>;
}
