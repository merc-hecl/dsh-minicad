import React, { useState } from "react";
import { Button, DisclosureRow, IconWarningOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";

const fmt = n => Number(n.toFixed(4));
const delta = n => (fmt(n) > 0 ? "+" : "") + fmt(n);
const size = values => values.map(fmt).join(" × ") + " mm";

function Row({ label, value, warning }) {
  return <div className="mc-canvas-pair"><span>{warning && <IconWarningOutlineRegular size={14} />} {label}</span><span>{value}</span></div>;
}

function PartChange({ part, tr, onPart }) {
  const { before, after, name, id } = part;
  const shift = before && after && after.center.map((n, i) => n - before.center[i]);
  return <div className="mc-command-stack">
    {onPart && after ? <Button variant="ghost" size="sm" onClick={() => onPart(id)}><span>{name}</span></Button> : <strong>{name}</strong>}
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

export function ChangeReview({ review, validation, tr, language, onFeature, onPart }) {
  if (!review) return null;
  const { parameters, parts, volumeDelta, measurements, patterns, rebuilt, reused } = review;
  const local = label => typeof label === "string" ? label : label?.[language];
  const display = (value, label) => local(label) ?? (typeof value === "boolean" ? value ? tr("开","On") : tr("关","Off") :
    typeof value === "number" ? fmt(value) : value);
  const checks = [...measurements, ...(validation?.results ?? []).map((r, i) => ({
    name: r.name ?? tr("检查 ","Check ") + (i + 1), value: r.value, unit: r.unit, status: r.passed ? "passed" : "failed",
    limit: r.expected != null ? "= " + fmt(r.expected) : [r.min != null && "≥ " + fmt(r.min), r.max != null && "≤ " + fmt(r.max)].filter(Boolean).join(" / "),
  }))];
  const status = { measured: "", passed: tr("通过","Passed"), failed: tr("未通过","Failed"), unresolved: tr("无法测量","Unresolved") };
  return <div className="mc-review">
    {(review.adjustments ?? parameters).map(p => <Row key={p.id ?? p.key} label={local(p.label) ?? p.id ?? p.key}
      value={display(p.from, p.fromLabel) + " → " + display(p.to, p.toLabel) + (p.unit ? " " + p.unit : "")} />)}
    {review.size?.every(Number.isFinite) && <Row label={tr("外形尺寸","Overall size")} value={size(review.size)} />}
    {!parts.length && review.previousSize?.every(Number.isFinite) && review.size?.map((n, i) =>
      fmt(n) !== fmt(review.previousSize[i]) && <Row key={i} label={"XYZ"[i] + tr(" 尺寸"," size")}
        value={fmt(review.previousSize[i]) + " → " + fmt(n) + " mm"} />)}
    {volumeDelta != null && !!fmt(volumeDelta) && <Row label={tr("总体积变化","Total volume change")} value={delta(volumeDelta) + " mm³"} />}
    {parts.length > 0 && <section><strong>{tr("零件变化","Part changes")} · {parts.length}</strong>
      {parts.map(part => <PartChange key={part.id} part={part} tr={tr} onPart={onPart} />)}</section>}
    {(checks.length > 0 || patterns.length > 0) && <section>
      <strong>{tr("检查结果","Checks")}</strong>
      {checks.map((r, i) => <Row key={i} label={r.name} warning={["failed","unresolved"].includes(r.status)}
        value={[Number.isFinite(r.value) && fmt(r.value) + (r.unit ? " " + r.unit : ""), r.status === "failed" && r.limit, status[r.status]].filter(Boolean).join(" · ")} />)}
      {patterns.map(p => <div key={p.featureId} className="mc-command-stack">
        {onFeature ? <Button variant="ghost" size="sm" onClick={() => onFeature(p.featureId)}><span>{p.name}</span></Button> : <span>{p.name}</span>}
        <Row label={tr("相邻孔中心距","Hole pitch")} value={fmt(p.pitch) + " mm"} />
        <Row label={tr("孔口直径","Opening diameter")} value={fmt(p.diameter) + " mm"} />
        <Row label={p.clearance < -1e-7 ? tr("孔口重叠","Opening overlap") : tr("孔口间距","Opening gap")}
          value={fmt(Math.abs(p.clearance)) + " mm"} warning={p.clearance < -1e-7} />
      </div>)}
    </section>}
    {rebuilt != null && <Row label={tr("建模步骤","Modeling steps")} value={tr("重建 ","Rebuilt ") + rebuilt + tr(" · 复用 "," · Reused ") + reused} />}
  </div>;
}

export function PreviewReview({ preview, tr, language }) {
  const [expanded, setExpanded] = useState(false);
  const review = preview?.review;
  if (!review) return null;
  const count = (preview.validation?.results?.filter(r => !r.passed).length ?? 0) +
    review.patterns.filter(p => p.clearance < -1e-7).length +
    review.measurements.filter(r => ["failed","unresolved"].includes(r.status)).length;
  const title = [tr("预览结果","Preview"), review.parts.length > 0 && review.parts.length + tr(" 个零件变化"," part changes"),
    count > 0 && count + tr(" 项需关注"," warnings")].filter(Boolean).join(" · ");
  return <div className="mc-panel-scroll mc-preview-results">
    <DisclosureRow expandable expandOnRowClick open={expanded} onToggle={() => setExpanded(!expanded)}
      title={preview.validation?.passed === false ? tr("预览检查未通过","Preview checks failed") : title}>
      <ChangeReview review={review} validation={preview.validation} tr={tr} language={language} />
    </DisclosureRow>
  </div>;
}
