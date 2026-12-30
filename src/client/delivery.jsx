import React, { useState } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { deliveryParts } from "../shared/delivery.js";
import { InspectionResults } from "./inspections.jsx";

const number = n => Number(n.toFixed(4));

export function Delivery({ project, request, download, Picker, language, tr }) {
  const { design, id: projectId, modelFile, head: revision } = project;
  const parts = deliveryParts(design);
  const [scope, setScope] = useState("product");
  const [busy, setBusy] = useState("");
  const [file, setFile] = useState(null);
  const [comparison, setComparison] = useState(null);
  const [error, setError] = useState("");
  const member = scope.startsWith("part:") ? scope.slice(5) : null;
  const selected = parts.filter(p => member ? p.id === member : scope === "all" || !p.properties?.reference);
  const volume = selected.every(p => Number.isFinite(p.volume)) ? selected.reduce((sum, p) => sum + p.volume, 0) : null;
  const options = [
    { id: "product", label: tr("制造件", "Production parts") },
    { id: "all", label: tr("全部零件", "All parts") },
    ...parts.filter(p => p.id).map(p => ({ id: "part:" + p.id, label: p.name })),
  ];
  async function save(format) {
    setBusy(format);
    setError("");
    setFile(null);
    const selection = member ? { part: member } : { scope };
    try {
      const output = await request("export", { projectId, modelFile, revision, format,
        ...(["step", "stl"].includes(format) ? selection : {}) });
      download(output);
      setFile({ name: output.name, ...output.report?.readback });
    } catch (e) { setError(e.localized?.[language] ?? e.message); }
    finally { setBusy(""); }
  }
  const action = (format, label, disabled) => <Button size="sm" variant="outline" disabled={!!busy || disabled}
    onClick={() => save(format)}>{busy === format ? "…" : label}</Button>;
  async function compare() {
    if (comparison) { setComparison(null); return; }
    setBusy("compare");
    setError("");
    try { setComparison(await request("design_options", { projectId, modelFile, expectedRevision: revision })); }
    catch (e) { setError(e.localized?.[language] ?? e.message); }
    finally { setBusy(""); }
  }
  return <div className="mc-command-stack">
    <strong>{modelFile} · v{revision}</strong>
    {project.models.filter(m => m.head && !m.workspace?.archived).length > 1 &&
      <Button variant="outline" size="sm" disabled={!!busy} aria-expanded={!!comparison} onClick={compare}>
        {tr("方案比较 · 制造件", "Compare production parts")}</Button>}
    {comparison?.map(item => <div key={item.modelFile} className="mc-check">
      <strong>{item.name} · v{item.revision}</strong>
      {item.product.size && <div>{item.product.size.map(number).join(" × ")} mm</div>}
      <div className="mc-canvas-pair">
        <span>{item.product.volume == null ? "—" : number(item.product.volume) + " mm³"}</span>
        {!!item.checks.length && <span>{tr("通过", "Passed")} · {item.checks.filter(c => c.status === "passed").length}/{item.checks.length}</span>}
      </div>
      <InspectionResults items={item.checks} language={language} tr={tr} />
    </div>)}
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
