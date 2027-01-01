import React, { useState } from "react";
import { Button, DisclosureRow, Input, Switch } from "@deepseek-ai/dsh-client-ui-primitives";
import { ExternalChanges } from "./change-review.jsx";

export function sourceFiles(files, command) {
  if (command === "files.solidcraft") return files.filter(f => /\.sc$/i.test(f.path));
  if (command === "files.stepImport") return files.filter(f => /\.st(e)?p$/i.test(f.path));
  return files;
}

export function externalEdit(feature, draft) {
  if (!feature?.external) return;
  const { file, document } = feature.external;
  const edit = { op: "update_external", id: feature.id };
  if (draft.reload || draft.file !== file) return { ...edit, file: draft.file };
  const parameters = document?.parameters.flatMap(({ name, expression }, i) => {
    const value = draft.expressions?.[i]?.trim();
    return value == null || value === expression ? [] : [{ name, expression: value }];
  });
  if (parameters?.length) return { ...edit, parameters, writeBack: !!draft.writeBack };
}

export function ExternalFields({ feature, draft, modify, review, tr }) {
  const [expanded, setExpanded] = useState(false);
  const { file, sha256, document, previous } = feature.external;
  const edit = externalEdit(feature, draft);
  const replaced = draft.file !== file;
  const saved = review?.external?.find(source => source.id === feature.id && source.previous);
  const writeLabel = tr("提交时回写 .sc 原件", "Update original .sc on commit");
  return <div className="mc-command-stack">
    <div className="mc-canvas-pair">
      <span>{tr("来源版本", "Source revision")}</span>
      <span title={sha256}>{previous && previous.sha256.slice(0, 8) + " → "}{sha256.slice(0, 8)}</span>
    </div>
    {document && <div className="mc-canvas-pair">
      <span>SolidCraft · {document.units}</span>
      <span>{tr("草图", "Sketches")} {document.sketches.length} · {tr("特征", "Features")} {document.timeline.length}</span>
    </div>}
    {saved && <DisclosureRow expandable expandOnRowClick open={expanded} onToggle={() => setExpanded(!expanded)}
      title={tr("外部零件变更", "Source changes") + " · " + saved.changes.length}>
      <ExternalChanges sources={[saved]} tr={tr} />
    </DisclosureRow>}
    {!replaced && <Button size="sm" variant="outline" aria-pressed={!!draft.reload}
      onClick={() => modify({ reload: !draft.reload, writeBack: false })}>
      {draft.reload ? tr("取消重新读取", "Cancel reload") : tr("重新读取文件", "Reload file")}
    </Button>}
    {!replaced && !draft.reload && !!document?.parameters.length && <>
      <strong>{tr("原生参数", "Native parameters")}</strong>
      {document.parameters.map(({ name, expression }, i) => <label className="mc-command-field" key={name}>
        <span>{name}</span>
        <Input aria-label={name} value={draft.expressions?.[i] ?? expression}
          onChange={e => modify({ expressions: { ...draft.expressions, [i]: e.target.value }, writeBack: !!edit?.writeBack })} />
      </label>)}
      {/^(resources|references)[/\\]/.test(file) && <div className="mc-canvas-pair">
        <span>{writeLabel}</span>
        <Switch label={writeLabel} disabled={!edit?.parameters} checked={!!edit?.writeBack}
          onChange={writeBack => modify({ writeBack })} />
      </div>}
    </>}
  </div>;
}
