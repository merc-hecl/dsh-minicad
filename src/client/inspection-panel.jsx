import React, { useLayoutEffect, useState } from "react";
import { Button, Menu, Tooltip, IconChevronDownOutlineRegular, IconCloseOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";

function VisibilityIcon({ hidden }) {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
    <path d="M1.5 8s2.3-4.5 6.5-4.5S14.5 8 14.5 8s-2.3 4.5-6.5 4.5S1.5 8 1.5 8Z" />
    <circle cx="8" cy="8" r="2" />{hidden && <path d="m2 2 12 12" strokeWidth="1.5" />}
  </svg>;
}

export function ModelPicker({ project, busy, onModel, onMenuOpenChange, t }) {
  const [modelMenu, setModelMenu] = useState(false);
  const menuVisible = modelMenu && !busy;
  useLayoutEffect(() => {
    onMenuOpenChange?.(menuVisible);
    return () => onMenuOpenChange?.(false);
  }, [menuVisible, onMenuOpenChange]);
  return project.models.length > 1 && <Menu portal dense autoFocus minWidthFromAnchor className="mc-inspection-model-menu" open={menuVisible}
        onClose={() => setModelMenu(false)} selectedIds={[project.modelFile]}
        anchor={<Button className="mc-inspection-model-picker" variant="outline"
          disabled={busy} aria-label={t("modelSpecifications")} aria-haspopup="menu" aria-expanded={menuVisible}
          onClick={() => setModelMenu(value => !value)}>
          <span title={project.modelFile}>{project.workspace?.name ?? project.modelFile}</span><IconChevronDownOutlineRegular size={14} />
        </Button>}
        items={project.models.map(model => ({ id: model.modelFile, label: model.workspace ? model.workspace.name + (model.workspace.archived ? " · " + t("archivedWorkspace") : "") : model.modelFile }))}
        onSelect={id => { setModelMenu(false); if (id !== project.modelFile) onModel(id); }} />;
}

export function InspectionPanel({ project, parts, hidden, setHidden, onModel, onMenuOpenChange, onClose, busy, t }) {
  const hasParts = parts?.length > 1;
  return <section id="mc-model-inspection" className="mc-inspection mc-panel" aria-label={t(hasParts ? "inspectModel" : "modelSpecifications")}>
    <div className="mc-inspection-content mc-panel-scroll">
      {hasParts && <header><strong>{t("inspectModel")}</strong><Button variant="ghost" size="sm" icon={<IconCloseOutlineRegular size={14} />} aria-label={t("close")} onClick={onClose} /></header>}
      <ModelPicker project={project} busy={busy} onModel={onModel} onMenuOpenChange={onMenuOpenChange} t={t} />
      {hasParts && <>
      <div className="mc-inspection-actions mc-inspection-parts-heading"><strong>{t("assemblyParts")}</strong>
        <Button variant="ghost" size="sm" disabled={!hidden.length} onClick={() => setHidden([])}>{t("showAllParts")}</Button></div>
      <div className="mc-inspection-parts">{parts.map(part => {
        const invisible = hidden.includes(part.id);
        const visibilityLabel = t(invisible ? "showPart" : "hidePart") + " · " + part.name;
        return <div key={part.id} className="mc-inspection-part" data-hidden={invisible || undefined}>
          <Tooltip label={visibilityLabel} portal><Button variant="ghost" size="sm" className="mc-part-visibility" aria-label={visibilityLabel}
            icon={<VisibilityIcon hidden={invisible} />} onClick={() => {
              setHidden(invisible ? hidden.filter(id => id !== part.id) : [...hidden, part.id]);
            }} /></Tooltip>
          <span className="mc-part-name" title={[part.name, part.properties?.material, part.id].filter(Boolean).join(" · ")}>
            {part.properties?.code && part.properties.code + " · "}{part.name}</span>
        </div>;
      })}</div>
      </>}
    </div>
  </section>;
}

export function visiblePreview(preview, parts, hidden) {
  if (!preview || !parts?.length || !hidden.length) return preview;
  const visible = parts.filter(part => !hidden.includes(part.id));
  const face = index => visible.some(part => index >= part.faceStart && index < part.faceStart + part.faceCount);
  const edge = index => visible.some(part => index >= part.edgeStart && index < part.edgeStart + part.edgeCount);
  const triangles = [], faces = [], edges = [], edgeIds = [];
  preview.faceIndices.forEach((index, i) => {
    if (face(index)) { faces.push(index); triangles.push(...preview.indices.subarray(i * 3, i * 3 + 3)); }
  });
  preview.edgeIndices.forEach((index, i) => {
    if (edge(index)) { edgeIds.push(index); edges.push(...preview.edges.subarray(i * 6, i * 6 + 6)); }
  });
  return { ...preview, indices: new Uint32Array(triangles), faceIndices: new Uint32Array(faces), edges: new Float32Array(edges), edgeIndices: new Uint32Array(edgeIds) };
}
