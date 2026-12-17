import { useEffect, useMemo, useRef, useState } from "react";
import { changedValues, distinctOptions, parameterEdits } from "../shared/proposal.js";
import { canvasModel } from "./canvas-model.js";
import { validDimension } from "../shared/dimensions.js";

export function useCanvasEdit({ project, workspace, enabled, disabled, language, request, onApplied, onOperation, showError }) {
  const model = project?.design?.featureModel;
  const view = project?.context;
  const job = view?.proposal;
  const key = JSON.stringify([project?.id, project?.modelFile, project?.head]);
  const [panel, setPanel] = useState(null);
  const [focus, setFocus] = useState(null);
  const [before, setBefore] = useState(false);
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
  const review = job && { id: job.id, version: job.version };
  const values = drag ? { ...job?.draft, [drag.id]: drag.value } : job?.draft ?? {};
  const identity = JSON.stringify([key, review, values, view?.shown]);
  const hasChanges = !!Object.keys(values).length;
  const pending = active && hasChanges && !disabled;
  const current = pending && trial?.key === identity ? trial : null;
  const preview = !before && current?.result;
  const locked = busy || disabled;
  const tr = (zh, en) => language === "zh" ? zh : en;
  useEffect(() => {
    setPanel(job && (job.options.length > 1 || Object.keys(job.draft).length > 1) ? "review" : null);
    setFocus(null);
    setBefore(false);
    setDrag(null);
  }, [project?.id, project?.modelFile, job?.id]);
  useEffect(() => { setDrag(null); }, [key]);
  useEffect(() => { if (!data?.selected && panel === "measure") setPanel(null); }, [data?.selected, panel]);
  useEffect(() => { if (!enabled) { setPanel(null); setBefore(false); } }, [enabled]);
  useEffect(() => {
    if (!active) setDrag(null);
    if (!pending) { setTrial(null); return; }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const result = await request("execute", { ...target, operations: parameterEdits(values), scene: true, commit: false }, controller.signal);
        if (!controller.signal.aborted) setTrial({ key: identity, result });
      } catch (error) {
        if (!controller.signal.aborted) setTrial({ key: identity, error: error.localized?.[language] ?? error.message });
      }
    }, drag ? 150 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [active, pending, identity, request, language]);
  useEffect(() => {
    if (!active || panel !== "fit" || !project.design.parts?.length || disabled) { setFit(null); return; }
    const controller = new AbortController();
    const parts = project.design.parts;
    const pairs = parts.flatMap((a,i) => parts.slice(i+1).map(b => ({ from: a.id, to: b.id })));
    const draft = hasChanges && !before;
    setFit(null);
    const query = draft ? request("execute", { ...target, operations: parameterEdits(values), commit: false, pairs }, controller.signal)
      : request("fit", { ...target, pairs }, controller.signal);
    query.then(result => { if (!controller.signal.aborted) setFit({ items: result.fit ?? result.items }); })
      .catch(error => { if (!controller.signal.aborted) setFit({ error: error.localized?.[language] ?? error.message }); });
    return () => controller.abort();
  }, [active, panel, identity, before, request, language, disabled]);

  async function run(action) {
    if (saving.current || locked) return;
    saving.current = true;
    setBusy(true);
    try { await action(); }
    finally { setBusy(false); saving.current = false; }
  }
  function publish(method, changes, summary) {
    return run(async () => {
      onOperation({ phase: "working" });
      try {
        const payload = method === "execute" ? { operations: parameterEdits(changes), summary, review } : {};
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
    setBefore(false);
    return run(() => workspace.update(patch));
  }
  function change(next) {
    return update({ review: { ...review, values: changedValues(model, next, view.locks) } });
  }
  function edit(field, value) {
    setDrag(null);
    if (locked || field.locked || !validDimension(field, value) || value === (job?.draft[field.id] ?? field.value)) return;
    if (job) return change({ ...job.draft, [field.id]: value });
    return publish("execute", { [field.id]: value }, field.label + " · " + value + " " + field.unit);
  }
  function open(name, id) {
    setFocus(id);
    setPanel(name);
    if (!name) setBefore(false);
  }
  if (!active) return null;
  const options = job ? distinctOptions(model, job.options, view.locks) : [];
  const ranges = preview?.ranges ?? workspace.scene?.ranges ?? [];
  const measured = ranges.find(r => r.id === data.selected?.id);
  const dimensions = [];
  if (labels && !before && (panel === "parameters" || panel === "review")) {
    for (const field of data.fields) {
      if (panel === "review" && !field.pending) continue;
      if (!field.published && field.id !== focus && !field.pending) continue;
      if (!field.pending && !data.selected && !field.published) continue;
      if (data.selected && !field.pending && !data.related.has(field.id)) continue;
      const anchor = ranges.find(r => r.id === field.object);
      if (anchor) dimensions.push({ ...field, anchor });
      if (dimensions.length === 3) break;
    }
  }
  const modified = current?.result ? model.parameters.filter(p => !Number.isFinite(p.definition) && p.value !== current.result.values[p.id]) : [];
  return { ...data, measured, modified, model, view, tr, project, job, options, values, current, preview, before, setBefore,
    locked, panel, focus, open, pickMode, setPickMode, dimensions, labels, setLabels, edit, setDrag, update, change, fit,
    loading: pending && !current, error: current?.error, hasChanges,
    lock: field => update({ lock: { id: field.id, locked: !field.locked }, ...(review ? { review } : {}) }),
    apply: () => publish("execute", job.draft, job.title),
    dismiss: () => update({ review: { ...review, dismiss: true } }),
    travel: method => publish(method),
    restore: () => update({ isolate: null, visibility: Object.fromEntries(view.objects.filter(o => !o.selection).map(o => [o.id,o.visible])) }),
    hide: o => update({ isolate: null, visibility: { [o.id]: !o.visible } }),
    isolate: o => update({ isolate: view.isolate === o.id ? null : o.id, focused: o.id }),
  };
}
