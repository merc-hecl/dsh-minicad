import React, { useState } from "react";
import { Button, DisclosureRow, Input } from "@deepseek-ai/dsh-client-ui-primitives";

const mm = value => Number(value.toFixed(3));

export function HoleDrawings({ project, request, download, Picker, language, tr, run, locked }) {
  const { design, id: projectId, modelFile, head: revision } = project;
  const { drawings = [], parts = [] } = design;
  const [open, setOpen] = useState(!drawings.length);
  const [part, setPart] = useState(parts[0]?.id);
  const [id, setId] = useState("");
  const [title, setTitle] = useState("");
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const disabled = busy || locked;
  const create = () => run({ operations: [{ op: "set_drawing", id: id.trim(), title: title.trim() || id.trim(), part }] },
    tr("生成孔位图", "Create hole sheet") + " · " + id.trim());
  async function load(drawingId) {
    setError("");
    setBusy(true);
    try {
      setFile(await request("export", { projectId, modelFile, revision, drawingId, format: "svg", language }));
    } catch (e) { setError(e.localized?.[language] ?? e.message); }
    finally { setBusy(false); }
  }
  return <>
    <strong>{tr("关联图纸", "Drawings")}</strong>
    {drawings.map(d => <div className="mc-command-stack" key={d.id}>
      <div className="mc-canvas-pair">
        <strong>{d.id}{d.id !== d.title && " · " + d.title}</strong>
        <span>{d.ready ? tr("已关联", "Linked") : tr("待复核", "Review")}</span>
      </div>
      {d.error ? <span>{tr("关联零件已失效", "Part missing")}</span> : <>
        <span>{tr("俯视图", "Top view")} · {d.rows.length} {tr("处标注", "annotations")} · A3</span>
        {d.missing.map(r => <span key={r.face}>{tr("漏标", "Missing")} · X {mm(r.x)}　Y {mm(r.y)}　Ø{mm(r.diameter)} mm</span>)}
        {d.unresolved.map(r => <span key={r.number}>H{r.number} · {tr("引用失效", "Lost reference")}</span>)}
        {!!d.unsupported.length && <span>{tr("非轴向孔", "Off-axis bores")} · {d.unsupported.length}</span>}
        {!!d.overflow && <span>{tr("超出表格", "Overflow")} · {d.overflow}</span>}
        {file?.report.id === d.id &&
          <img width="100%" alt={d.title} src={"data:image/svg+xml;base64," + file.data} />}
      </>}
      <div className="mc-command-actions">
        {!d.error && <Button size="sm" variant="outline" disabled={busy} onClick={() => load(d.id)}>{tr("查看", "View")}</Button>}
        {file?.report.id === d.id && <Button size="sm" variant="outline" onClick={() => download(file)}>SVG</Button>}
        {!d.error && !!(d.missing.length || d.unresolved.length) &&
          <Button size="sm" variant="outline" disabled={disabled} onClick={() =>
            run({ operations: [{ op: "set_drawing", id: d.id }] }, tr("重新关联孔位", "Reassociate bores") + " · " + d.id)}>
            {tr("按当前孔位重标", "Update annotations")}</Button>}
        <Button size="sm" variant="ghost" disabled={disabled} onClick={() =>
          run({ operations: [{ op: "remove_drawing", id: d.id }] }, tr("移除图纸", "Remove drawing") + " · " + d.id)}>
          {tr("移除", "Remove")}</Button>
      </div>
    </div>)}
    {design.metrics.solidCount > 0 &&
      <DisclosureRow expandable expandOnRowClick title={tr("新建孔位图", "New hole sheet")} open={open} onToggle={() => setOpen(!open)}>
        <div className="mc-command-stack">
          {!!parts.length && <Picker value={part} items={parts.map(p => ({ id: p.id, label: p.name }))} onChange={setPart} />}
          <Input value={id} placeholder={tr("图号", "Drawing ID")} onChange={e => setId(e.target.value)} />
          <Input value={title} placeholder={tr("图名（可选）", "Title (optional)")} onChange={e => setTitle(e.target.value)} />
          <Button size="sm" variant="outline" onClick={create} disabled={disabled || !id.trim() || drawings.some(d => d.id === id.trim())}>
            {tr("生成孔位图", "Create hole sheet")}</Button>
        </div>
      </DisclosureRow>}
    {error && <span role="alert">{error}</span>}
  </>;
}
