import { useEffect, useMemo, useRef, useState } from "react";
import { canvasModel } from "./canvas-model.js";
import { validDimension } from "../shared/dimensions.js";

export function useCanvasEdit({ project, workspace, enabled, disabled, language, request, onApplied, onOperation, showError }) {
  const model = project?.design?.featureModel;
  const view = project?.context;
  const key = JSON.stringify([project?.id, project?.modelFile, project?.head]);
  const [panel, setPanel] = useState(null);
  const [focus, setFocus] = useState(null);
  const [drag, setDrag] = useState(null);
  const [busy, setBusy] = useState(false);
  const [trial, setTrial] = useState(null);
  const [fit, setFit] = useState(null);
  const [pickMode, setPickMode] = useState("auto");
  const [labels, setLabels] = useState(true);
  const saving = useRef(false);
  const active = enabled && !!model;
  const data = useMemo(() => model && canvasModel(project, language), [project, language, model]);
  const target = { projectId: project?.id, modelFile: project?.modelFile, expectedRevision: project?.head };
  const values = drag ? { [drag.id]: drag.value } : {};
  const identity = JSON.stringify([key, drag, view?.shown]);
  const pending = active && !!drag && !disabled;
  const current = pending && trial?.key === identity ? trial : null;
  const preview = current?.result;
  const locked = busy || disabled;
  const tr = (zh, en) => language === "zh" ? zh : en;
  useEffect(() => {
    setPanel(null);
    setFocus(null);
  }, [project?.id, project?.modelFile]);
  useEffect(() => { setDrag(null); }, [key]);
  useEffect(() => { if (!data?.selected && panel === "measure") setPanel(null); }, [data?.selected, panel]);
  useEffect(() => { if (!enabled) setPanel(null); }, [enabled]);
  useEffect(() => {
    if (!active) setDrag(null);
    if (!pending) { setTrial(null); return; }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const result = await request("execute", { ...target, operations: [{ op: "set_parameter", id: drag.id, value: drag.value }], scene: true, commit: false }, controller.signal);
        if (!controller.signal.aborted) setTrial({ key: identity, result });
      } catch (error) {
        if (!controller.signal.aborted) setTrial({ key: identity, error: error.localized?.[language] ?? error.message });
      }
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [active, pending, identity, request, language]);
  useEffect(() => {
    if (!active || panel !== "fit" || !project.design.parts?.length || disabled) { setFit(null); return; }
    const controller = new AbortController();
    const parts = project.design.parts;
    const pairs = parts.flatMap((a,i) => parts.slice(i+1).map(b => ({ from: a.id, to: b.id })));
    setFit(null);
    request("fit", { ...target, pairs }, controller.signal)
      .then(result => { if (!controller.signal.aborted) setFit({ items: result.items }); })
      .catch(error => { if (!controller.signal.aborted) setFit({ error: error.localized?.[language] ?? error.message }); });
    return () => controller.abort();
  }, [active, panel, key, request, language, disabled]);

  async function run(action) {
    if (saving.current || locked) return;
    saving.current = true;
    setBusy(true);
    try { await action(); }
    finally { setBusy(false); saving.current = false; }
  }
  function publish(method, payload) {
    return run(async () => {
      onOperation({ phase: "working" });
      try {
        const result = await request(method, { ...target, ...payload });
        onOperation({ phase: "done", revision: result.head });
        await onApplied(project);
      } catch (error) {
        onOperation({ phase: "error", error: error.localized?.[language] ?? error.message });
        showError(error);
      }
    });
  }
  function update(patch) {
    return run(() => workspace.update(patch));
  }
  function edit(field, value) {
    setDrag(null);
    if (locked || !validDimension(field, value) || value === field.value) return;
    return publish("execute", {
      operations: [{ op: "set_parameter", id: field.id, value }],
      summary: field.label + " · " + value + " " + field.unit,
    });
  }
  function open(name, id) {
    setFocus(id);
    setPanel(name);
  }
  if (!active) return null;
  const ranges = preview?.ranges ?? workspace.scene?.ranges ?? [];
  const measured = ranges.find(r => r.id === data.selected?.id);
  const dimensions = [];
  if (labels && panel === "parameters") {
    for (const field of data.fields) {
      if (!field.published && field.id !== focus) continue;
      if (data.selected && !data.related.has(field.id)) continue;
      const anchor = ranges.find(r => r.id === field.object);
      if (anchor) dimensions.push({ ...field, anchor });
      if (dimensions.length === 3) break;
    }
  }
  const modified = current?.result ? model.parameters.filter(p => !Number.isFinite(p.definition) && p.value !== current.result.values[p.id]) : [];
  return { ...data, measured, modified, model, view, tr, project, values, current, preview,
    locked, panel, focus, open, pickMode, setPickMode, dimensions, labels, setLabels, edit, setDrag, update, fit,
    error: current?.error, hasChanges: !!drag,
    travel: method => publish(method, {}),
    restore: () => update({ isolate: null, visibility: Object.fromEntries(view.objects.filter(o => !o.selection).map(o => [o.id,o.visible])) }),
    hide: o => update({ isolate: null, visibility: { [o.id]: !o.visible } }),
    isolate: o => update({ isolate: view.isolate === o.id ? null : o.id, focused: o.id }),
  };
}
