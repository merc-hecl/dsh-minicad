import React, { useState } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { deliveryParts } from "../shared/delivery.js";

const number = n => Number(n.toFixed(4));

export function Delivery({ project, request, download, Picker, language, tr }) {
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
