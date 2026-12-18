import React, { useEffect, useState } from "react";
import { Button, Menu, StateDot, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconCloseOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import { ErrorDetails } from "./workbench-dialog.jsx";
import { errorDetail } from "../shared/errors.js";

export function VersionDiff({ project, request, onResult, onClose, t, language }) {
  const versions = [...project.revisions].sort((a, b) => b.revision - a.revision);
  const others = project.models.filter(m => m.head && m.modelFile !== project.modelFile);
  const [targetFile, setTargetFile] = useState(versions.length === 1 ? others[0]?.modelFile : undefined);
  const target = others.find(m => m.modelFile === targetFile);
  const [baseRevision, setBaseRevision] = useState(project.head);
  const [targetRevision, setTargetRevision] = useState(versions.find(item => item.revision === project.head)?.parent
    ?? versions.find(item => item.revision !== project.head)?.revision ?? project.head);
  const [menu, setMenu] = useState(null), [result, setResult] = useState(null), [error, setError] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    let disposed = false;
    setResult(null); setError(null); onResult(null);
    request("compare", { projectId: project.id, modelFile: project.modelFile, baseRevision, targetModelFile: target?.modelFile, targetRevision: target?.head ?? targetRevision }, controller.signal)
      .then(data => { if (!disposed) { setResult(data); onResult(data.mode === "metrics" ? null : data); } })
      .catch(error => { if (!disposed && error.name !== "AbortError") setError(errorDetail(error)); });
    return () => { disposed = true; controller.abort(); onResult(null); };
  }, [project.id, project.modelFile, baseRevision, targetRevision, target?.modelFile, target?.head, request, onResult]);
  const number = new Intl.NumberFormat(language === "zh" ? "zh-CN" : "en-US", { maximumSignificantDigits: 6 });
  const picker = side => {
    const external = side === "target" && target;
    const value = side === "base" ? baseRevision : targetRevision;
    const label = external ? (target.workspace?.name ?? target.modelFile) + " · v" + target.head : "v" + value;
    return <Menu className="mc-diff-version" portal open={menu === side} onClose={() => setMenu(null)} selectedIds={[external ? targetFile : String(value)]}
        anchor={<Button className="mc-diff-picker" variant="ghost" size="sm" aria-haspopup="menu" aria-expanded={menu === side}
          aria-label={`${t(side === "base" ? "diffBase" : "diffTarget")} · ${label}`}
          onClick={() => setMenu(menu === side ? null : side)}>
          <span className="mc-diff-picker-label">{t(side === "base" ? "diffBase" : "diffTarget")}</span>
          <span className="mc-diff-picker-value">{label}</span>
          <IconChevronDownOutlineRegular size={12} />
        </Button>}
        items={[...versions.map(item => ({ id: String(item.revision), label: `v${item.revision}${item.revision === project.head ? ` · ${t("current")}` : ""} · ${item.summary || t("savedVersion")}` })),
          ...(side === "target" ? others.map(m => ({ id: m.modelFile, label: (m.workspace?.name ?? m.modelFile) + " · v" + m.head })) : [])]}
        onSelect={id => {
          if (side === "base") setBaseRevision(Number(id));
          else if (others.some(m => m.modelFile === id)) setTargetFile(id);
          else { setTargetFile(undefined); setTargetRevision(Number(id)); }
          setMenu(null);
        }} />;
  };
  return <section className="mc-version-diff mc-panel" aria-label={t("compareVersion")}>
    <div className="mc-diff-heading"><strong>{t("compareVersion")}</strong>
      <div className="mc-diff-versions">
        {picker("base")}<IconChevronRightOutlineRegular className="mc-diff-direction" size={14} />{picker("target")}
      </div>
      <Button className="mc-diff-close" variant="ghost" size="sm" icon={<IconCloseOutlineRegular size={16} />} aria-label={t("closeDiff")} onClick={onClose} />
    </div>
    <div className="mc-diff-legend" aria-live="polite">
      {result?.mode === "metrics" ? <div className="mc-diff-metrics mc-panel-scroll">
        <strong>{language === "zh" ? "尺寸与体积对比 · 布尔差不可用" : "Dimensions and volume · Boolean unavailable"}</strong>
        {["sizeX", "sizeY", "sizeZ", "volume"].map((key,i) => <div key={key} className="mc-canvas-pair">
          {["X","Y","Z",language === "zh" ? "体积" : "Volume"][i]}
          <span>{number.format(result.before[key])} → {number.format(result.after[key])} {i === 3 ? "mm³" : "mm"}</span></div>)}
        {result.parameters.map(p => <div className="mc-canvas-pair" key={p.id}>{p.id}<span>{p.before ?? "—"} → {p.after ?? "—"}</span></div>)}
        {result.features.map(f => <div key={f.id} className="mc-canvas-pair">{f.name}
          <span>{language === "zh" ? { added: "新增", removed: "移除", modified: "修改" }[f.change] : f.change}</span></div>)}
        {result.parts.map(p => <div className="mc-canvas-pair" key={p.id}>{p.name}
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
