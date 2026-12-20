import React, { useLayoutEffect, useState } from "react";
import { Button, Menu, IconChevronDownOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";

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
