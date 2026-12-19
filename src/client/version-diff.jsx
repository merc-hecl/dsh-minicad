import React, { useEffect, useState } from "react";
import { Button, Menu, StateDot, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconCloseOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import { ErrorDetails } from "./workbench-dialog.jsx";
import { errorDetail } from "../shared/errors.js";

export function VersionDiff({ project, request, onResult, onClose, t, language }) {
  const versions = [...project.revisions].sort((a, b) => b.revision - a.revision);
  const others = project.models.filter(m => m.head && m.modelFile !== project.modelFile);
  const [beforeFile, setBeforeFile] = useState(versions.length === 1 ? others[0]?.modelFile : undefined);
  const externalModel = others.find(m => m.modelFile === beforeFile);
  const [afterRevision, setAfterRevision] = useState(project.head);
  const [beforeRevision, setBeforeRevision] = useState(versions.find(item => item.revision === project.head)?.parent
    ?? versions.find(item => item.revision !== project.head)?.revision ?? project.head);
  const [menu, setMenu] = useState(null), [result, setResult] = useState(null), [error, setError] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    let disposed = false;
    setResult(null); setError(null); onResult(null);
    request("compare", { projectId: project.id, modelFile: project.modelFile, baseRevision: afterRevision,
      targetModelFile: externalModel?.modelFile, targetRevision: externalModel?.head ?? beforeRevision }, controller.signal)
      .then(data => { if (!disposed) { setResult(data); onResult(data.mode === "metrics" ? null : data); } })
      .catch(error => { if (!disposed && error.name !== "AbortError") setError(errorDetail(error)); });
    return () => { disposed = true; controller.abort(); onResult(null); };
  }, [project.id, project.modelFile, afterRevision, beforeRevision, externalModel?.modelFile, externalModel?.head, request, onResult]);
  const number = new Intl.NumberFormat(language === "zh" ? "zh-CN" : "en-US", { maximumSignificantDigits: 6 });
  const picker = side => {
    const external = side === "before" && externalModel;
    const value = side === "before" ? beforeRevision : afterRevision;
    const label = external ? (external.workspace?.name ?? external.modelFile) + " · v" + external.head : "v" + value;
    const heading = t(side === "before" ? "diffBase" : "diffTarget");
    return <Menu className="mc-diff-version" portal open={menu === side} onClose={() => setMenu(null)} selectedIds={[external ? beforeFile : String(value)]}
        anchor={<Button className="mc-diff-picker" variant="ghost" size="sm" aria-haspopup="menu" aria-expanded={menu === side}
          aria-label={`${heading} · ${label}`}
          onClick={() => setMenu(menu === side ? null : side)}>
          <span className="mc-diff-picker-label">{heading}</span>
          <span className="mc-diff-picker-value">{label}</span>
          <IconChevronDownOutlineRegular size={12} />
        </Button>}
        items={[...versions.map(item => ({ id: String(item.revision), label: `v${item.revision}${item.revision === project.head ? ` · ${t("current")}` : ""} · ${item.summary || t("savedVersion")}` })),
          ...(side === "before" ? others.map(m => ({ id: m.modelFile, label: (m.workspace?.name ?? m.modelFile) + " · v" + m.head })) : [])]}
        onSelect={id => {
          if (side === "after") setAfterRevision(Number(id));
          else if (others.some(m => m.modelFile === id)) setBeforeFile(id);
          else { setBeforeFile(undefined); setBeforeRevision(Number(id)); }
          setMenu(null);
        }} />;
  };
  return <section className="mc-version-diff mc-panel" aria-label={t("compareVersion")}>
    <div className="mc-diff-heading"><strong>{t("compareVersion")}</strong>
      <div className="mc-diff-versions">
        {picker("before")}<IconChevronRightOutlineRegular className="mc-diff-direction" size={14} />{picker("after")}
      </div>
      <Button className="mc-diff-close" variant="ghost" size="sm" icon={<IconCloseOutlineRegular size={16} />} aria-label={t("closeDiff")} onClick={onClose} />
    </div>
    <div className="mc-diff-legend" aria-live="polite">
      {result?.mode === "metrics" ? <div className="mc-diff-metrics mc-panel-scroll">
        <strong>{language === "zh" ? "尺寸与体积对比 · 整体布尔差不可用" : "Dimensions and volume · Overall Boolean unavailable"}</strong>
        {["sizeX", "sizeY", "sizeZ", "volume"].map((key,i) => <div key={key} className="mc-canvas-pair">
          {["X","Y","Z",language === "zh" ? "体积" : "Volume"][i]}
          <span>{number.format(result.before[key])} → {number.format(result.after[key])} {i === 3 ? "mm³" : "mm"}</span></div>)}
        {!!result.changedParts?.length && <strong>{language === "zh" ? "逐件材料变化" : "Material changes by part"}</strong>}
        {result.changedParts?.map(p => <div className="mc-canvas-pair" key={p.id}>{p.name}
          <span>{[p.added && "+" + number.format(p.added.volume), p.removed && "−" + number.format(p.removed.volume)].filter(Boolean).join(" / ")} mm³</span></div>)}
        {result.unresolvedParts?.map(p => <div className="mc-canvas-pair" key={p.id}>{p.name}
          <span>{language === "zh" ? "零件布尔差不可用" : "Part Boolean unavailable"}</span></div>)}
        {result.parameters.map(p => <div className="mc-canvas-pair" key={p.id}>{p.id}<span>{p.before ?? "—"} → {p.after ?? "—"}</span></div>)}
        {result.features.map(f => <div key={f.id} className="mc-canvas-pair">{f.name}
          <span>{language === "zh" ? { added: "新增", removed: "移除", modified: "修改" }[f.change] : f.change}</span></div>)}
        {result.parts.filter(p => !result.changedParts?.some(item => item.id === p.id)).map(p => <div className="mc-canvas-pair" key={p.id}>{p.name}
          <span>{p.before ? number.format(p.before.volume) : "—"} → {p.after ? number.format(p.after.volume) : "—"} mm³</span></div>)}
      </div> : result ? <>
        {["added", "removed", "unchanged"].map(kind => <span key={kind} data-diff-kind={kind}>
          <i aria-hidden="true" />{t(`diff.${kind}`)}<span>{number.format(result[kind]?.volume || 0)} mm³</span>
        </span>)}
      </> : !error && <span role="status"><StateDot state="ongoing" />{t("diffLoading")}</span>}
    </div>
    {error && <div className="mc-diff-error" role="alert"><span>{t("diffFailed")}</span><ErrorDetails detail={error} t={t} /></div>}
  </section>;
}
