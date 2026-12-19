import { useEffect, useMemo, useRef, useState } from "react";
import { canvasModel, defaultVisibility } from "./canvas-model.js";

export function useCanvasEdit({ project, workspace, preview, enabled, disabled, language, request, onApplied, onOperation, showError }) {
  const model = project?.design?.featureModel;
  const view = project?.context;
  const key = JSON.stringify([project?.id, project?.modelFile, project?.head, project?.parameterPanel?.id]);
  const [panel, setPanel] = useState(null);
  const [focus, setFocus] = useState(null);
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(false);
  const [geometry, setGeometry] = useState(null);
  const [fit, setFit] = useState(null);
  const [pickMode, setPickMode] = useState("auto");
  const [labels, setLabels] = useState(true);
  const saving = useRef(false);
  const active = enabled && !!model;
  const data = useMemo(() => model && canvasModel(project, language), [project, language, model]);
  const target = { projectId: project?.id, modelFile: project?.modelFile, expectedRevision: project?.head };
  const reference = data?.targets.length === 1 && view.selection.length === 1 ? data.targets[0].reference : null;
  const pair = data?.pair;
  const locked = busy || disabled;
  const tr = (zh, en) => language === "zh" ? zh : en;
  useEffect(() => {
    setPanel(null);
    setFocus(null);
  }, [project?.id, project?.modelFile]);
  useEffect(() => { setDraft({}); setFocus(null); }, [key]);
  useEffect(() => { setFocus(null); }, [data?.selected?.id]);
  useEffect(() => { if (panel !== "parameters") setDraft({}); }, [panel]);
  useEffect(() => { if (!data?.selected && ["measure", "details"].includes(panel)) setPanel(null); }, [data?.selected, panel]);
  useEffect(() => { if (!enabled) setPanel(null); }, [enabled]);
  useEffect(() => {
    setGeometry(null);
    if (!active || !reference || disabled) return;
    const controller = new AbortController();
    const kind = data.targets[0].kind;
    request("query", { ...target, kind, selector: reference }, controller.signal)
      .then(result => { if (!controller.signal.aborted) setGeometry(result.items[0]); })
      .catch(error => { if (!controller.signal.aborted) setGeometry({ error: error.localized?.[language] ?? error.message }); });
    return () => controller.abort();
  }, [active, key, reference, request, language, disabled]);
  useEffect(() => {
    if (!active || panel !== "fit" || !project.design.parts?.length || disabled) { setFit(null); return; }
    const controller = new AbortController();
    const parts = project.design.parts;
    const pairs = pair ? [{ from: pair[0], to: pair[1] }] : parts.flatMap((a,i) => parts.slice(i+1).map(b => ({ from: a.id, to: b.id })));
    setFit(null);
    request("fit", { ...target, pairs }, controller.signal)
      .then(result => { if (!controller.signal.aborted) setFit({ items: result.items }); })
      .catch(error => { if (!controller.signal.aborted) setFit({ error: error.localized?.[language] ?? error.message }); });
    return () => controller.abort();
  }, [active, panel, key, request, language, disabled, pair?.[0], pair?.[1]]);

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
  function open(name, id) {
    setFocus(id);
    setPanel(name);
  }
  if (!active) return null;
  const ranges = preview?.ranges ?? workspace.scene?.ranges ?? [];
  const measured = ranges.find(r => r.id === data.selected?.id);
  const dimensions = [];
  if (labels && panel === "parameters") {
    const candidates = data.fields.filter(f => f.object && ["number", "integer"].includes(f.type) &&
      (!data.selected || data.related.has(f.id) || f.id === focus));
    const focused = candidates.find(f => f.id === focus);
    const primary = candidates.filter(f => f.published || !project.parameterPanel);
    if (focused && !primary.slice(0, 3).includes(focused)) primary.unshift(focused);
    for (const field of primary) {
      const anchor = ranges.find(r => r.id === field.object);
      if (anchor) dimensions.push({ ...field, anchor });
      if (dimensions.length === 3) break;
    }
  }
  return { ...data, measured, geometry: geometry?.id === reference || geometry?.error ? geometry : null,
    model, view, tr, language, project, draft, setDraft, preview, locked, panel, focus, open, pickMode, setPickMode,
    dimensions, labels, setLabels, update, fit, hasChanges: Object.keys(draft).length > 0,
    travel: method => publish(method, {}),
    restore: () => update(defaultVisibility(view)),
    hide: o => update({ isolate: null, visibility: { [o.id]: !o.visible } }),
    isolate: o => update({ isolate: view.isolate === o.id ? null : o.id, focused: o.id }),
  };
}
