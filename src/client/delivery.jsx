import React, { useEffect, useState } from "react";
import { Button, Input, Switch } from "@deepseek-ai/dsh-client-ui-primitives";
import { deliveryParts } from "../shared/delivery.js";
import { HoleDrawings } from "./hole-drawings.jsx";

const number = n => Number(n.toFixed(4));

function Handoff({ project, scope, request, tr, language }) {
  const { id: projectId, modelFile, head: expectedRevision } = project;
  const [reports, setReports] = useState(project.reports ?? []);
  const [history, setHistory] = useState(project.handoffs ?? []);
  const [selected, setSelected] = useState([]);
  const [sheets, setSheets] = useState([]);
  const [approval, setApproval] = useState("");
  const [review, setReview] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    request("get", { projectId, modelFile }).then(p => {
      if (active) { setReports(p.reports); setHistory(p.handoffs); }
    }).catch(e => { if (active) setError(e.localized?.[language] ?? e.message); });
    return () => { active = false; };
  }, [projectId, modelFile, expectedRevision, request, language]);
  async function submit(action) {
    setBusy(true);
    setError("");
    try {
      const result = await request("handoff", { projectId, modelFile, expectedRevision, scope, action,
        ...(sheets.length && { drawings: sheets, language }),
        ...(selected.length && { reports: selected }), ...(action === "issue" && { approval }) });
      setReview(result);
      if (result.record) { setApproval(""); setHistory(items => [...items, result.record]); }
    } catch (e) { setReview(null); setError(e.localized?.[language] ?? e.message); }
    finally { setBusy(false); }
  }
  const issues = {
    CHECK: tr("检查未通过", "Check not passed"), REPORT_MISSING: tr("报告缺失", "Missing report"),
    REPORT_CHANGED: tr("报告已更改", "Report changed"), WORKING_FILES_CHANGED: tr("工作文件已更改", "Files changed"),
    EMPTY_SELECTION: tr("无导出零件", "No parts selected"), APPROVAL_REQUIRED: tr("缺少批准记录", "Approval required"),
    DRAWING_MISSING: tr("缺少图纸", "Missing drawing"), DRAWING_REVIEW: tr("图纸待复核", "Drawing needs review"),
    DRAWING_EXCLUDED: tr("零件未导出", "Part excluded"),
  };
  return <>
    <strong>{tr("工程交接", "Handoff")}</strong>
    {project.design.drawings?.map(d => <Switch key={d.id} label={d.title + " · SVG"} disabled={busy}
      checked={sheets.includes(d.id)} onChange={checked => {
        setSheets(checked ? [...sheets, d.id] : sheets.filter(id => id !== d.id));
        setReview(null);
      }} />)}
    {reports.map(r => <Switch key={r.id} label={r.name + " · v" + r.revision + " · " + r.summary.total + tr(" 项", " cases")}
      disabled={busy} checked={selected.includes(r.id)} onChange={checked => {
        setSelected(checked ? [...selected, r.id] : selected.filter(i => i !== r.id));
        setReview(null);
      }} />)}
    <Button size="sm" variant="outline" disabled={busy} onClick={() => submit("review")}>
      {tr("复核交接要求和 STEP", "Review requirements and STEP")}</Button>
    {review?.issues.map((item, i) => <span key={i}>{issues[item.code] ?? item.code} {item.id}</span>)}
    {review?.ready && !review.record && <>
      <span>{tr("检查", "Checks")} · {review.criteria.length}　STEP · {review.readback.solids} {tr("实体", "solids")}</span>
      <Input placeholder={tr("批准记录", "Approval note")} value={approval} onChange={e => setApproval(e.target.value)} />
      <Button size="sm" disabled={busy || !approval.trim()} onClick={() => submit("issue")}>{tr("确认交接", "Issue handoff")}</Button>
    </>}
    {history.slice().reverse().map(item => <span key={item.id}>v{item.revision} · {item.approval} · STEP × {item.readback.solids}</span>)}
    {error && <span role="alert">{error}</span>}
  </>;
}

export function Delivery({ project, request, download, Picker, language, tr, run, locked }) {
  const { design, id: projectId, modelFile, head: revision } = project;
  const parts = deliveryParts(design);
  const sources = design.featureModel?.features.filter(f => f.external) ?? [];
  const [scope, setScope] = useState("product");
  const [busy, setBusy] = useState("");
  const [file, setFile] = useState(null);
  const [error, setError] = useState("");
  const member = scope.startsWith("part:") ? scope.slice(5) : null;
  const selected = parts.filter(p => member ? p.id === member : scope === "all" || !p.properties?.reference);
  const volume = selected.every(p => Number.isFinite(p.volume)) ? selected.reduce((sum, p) => sum + p.volume, 0) : null;
  const options = [
    { id: "product", label: tr("制造件", "Production parts") },
    { id: "all", label: tr("全部零件", "All parts") },
    ...parts.filter(p => p.id).map(p => ({ id: "part:" + p.id, label: p.name })),
  ];
  async function save(format, featureId) {
    setBusy(featureId ? featureId + "." + format : format);
    setError("");
    setFile(null);
    const selection = member ? { part: member } : { scope };
    try {
      const output = await request("export", { projectId, modelFile, revision, format,
        ...(featureId ? { featureId } : ["step", "stl"].includes(format) ? selection : {}) });
      download(output);
      setFile({ name: output.name, ...output.report?.readback });
    } catch (e) { setError(e.localized?.[language] ?? e.message); }
    finally { setBusy(""); }
  }
  const action = (format, label, disabled) => <Button size="sm" variant="outline" disabled={!!busy || disabled}
    onClick={() => save(format)}>{busy === format ? "…" : label}</Button>;
  return <div className="mc-command-stack">
    <strong>{modelFile} · v{revision}</strong>
    <Picker items={options} value={scope} onChange={value => { setScope(value); setFile(null); setError(""); }} />
    {parts.map((part, index) => <div className="mc-canvas-pair" key={part.id ?? index}>
      <span>{part.name}</span>
      <span>{part.properties?.reference && tr("参照 · ", "Reference · ")}
        {selected.includes(part) ? tr("导出", "Included") : tr("排除", "Excluded")}</span>
    </div>)}
    {volume !== null && !!selected.length && <div className="mc-canvas-pair"><span>{tr("实体体积", "Solid volume")}</span>
      <span>{number(volume)} mm³</span></div>}
    <div className="mc-command-actions">
      {action("step", "STEP", !selected.length || design.geometryType === "mesh")}
      {action("stl", "STL", !selected.length)}
    </div>
    {!!sources.length && <strong>{tr("外部特征源文件", "External source files")}</strong>}
    {sources.map(({ id, name, external }) => <div className="mc-command-stack" key={id}>
      <div className="mc-canvas-pair"><span>{name}</span><span title={external.file}>{external.sha256.slice(0, 8)}</span></div>
      <div className="mc-command-actions">
        {(external.format === "sc" ? ["sc", "step"] : ["step"]).map(format =>
          <Button key={format} size="sm" variant="outline" disabled={!!busy} onClick={() => save(format, id)}>
            {busy === id + "." + format ? "…" : format === "sc" ? "SolidCraft (.sc)" : tr("源 STEP", "Source STEP")}
          </Button>)}
      </div>
    </div>)}
    {(design.metrics.solidCount > 0 || design.drawings?.length > 0) && <HoleDrawings
      {...{ project, request, download, Picker, language, tr, run, locked }} />}
    {!member && design.metrics.solidCount > 0 && design.geometryType !== "mesh" &&
      <Handoff key={scope} {...{ project, scope, request, tr, language }} />}
    <strong>{tr("工程归档", "Archives")}</strong>
    <div className="mc-command-actions">
      {action("zip", tr("当前版本 ZIP", "Revision ZIP"))}
      {action("project", tr("完整工程 ZIP", "Project ZIP"))}
    </div>
    {file && <span role="status">{file.name}</span>}
    {file?.size && <div className="mc-command-stack">
      <strong>{tr("文件回读", "File readback")}</strong>
      <span>{file.size.map(number).join(" × ")} mm</span>
      {file.solids != null && <span>{tr("实体", "Solids")} · {file.solids}</span>}
      {file.triangles != null && <span>{tr("三角面", "Triangles")} · {file.triangles} · {file.closed ? tr("闭合", "Closed") : tr("未闭合", "Open")}</span>}
      {file.volume != null && <span>{number(file.volume)} mm³</span>}
    </div>}
    {error && <div role="alert">{error}</div>}
  </div>;
}
