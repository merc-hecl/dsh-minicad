import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { canvasModel, defaultVisibility } from "./canvas-model.js";
import { dimensionNames } from "../shared/dimensions.js";

export function useCanvasEdit({ project, workspace, preview, enabled, disabled, language, request, onApplied, onOperation, showError }) {
  const model = project?.design?.featureModel;
  const view = project?.context;
  const key = JSON.stringify([project?.id, project?.modelFile, project?.head, project?.parameterPanel?.id]);
  const [panel, setPanel] = useState(null);
  const [focus, setFocus] = useState(null);
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(false);
  const [geometry, setGeometry] = useState(null);
  const [origin, setOrigin] = useState(null);
  const [fit, setFit] = useState(null);
  const [directPick, setDirectPick] = useState(false);
  const [labels, setLabels] = useState(true);
  const saving = useRef(false);
  const active = enabled && !!project?.design;
  const data = useMemo(() => active && canvasModel(project, language), [project, language, active]);
  const target = { projectId: project?.id, modelFile: project?.modelFile, expectedRevision: project?.head };
  const reference = data && data.targets.length === 1 && view.selection.length === 1 ? data.targets[0].reference : null;
  const pair = data && data.pair;
  const locked = busy || disabled;
  const tr = (zh, en) => language === "zh" ? zh : en;
  useLayoutEffect(() => {
    setPanel(null);
    setDirectPick(false);
    setGeometry(null);
    setFit(null);
    setOrigin(null);
  }, [project?.id, project?.modelFile]);
  useLayoutEffect(() => { setDraft({}); setFocus(null); }, [key]);
  useEffect(() => { setFocus(null); }, [data?.selected?.id, reference]);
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
  const inspect = !!model && !!reference && (panel === "details" || panel === "parameters");
  const trace = origin?.key === key && origin.reference === reference ? origin : null;
  const fields = useMemo(() => {
    if (!model || !data || trace?.status !== "resolved") return data?.fields;
    const sources = new Set(trace.features.map(f => f.id));
    const names = dimensionNames(model, model.features.filter(f => sources.has(f.id)));
    return data.fields.map(field => {
      const name = names.get(field.key);
      if (!name || field.published || field.label[language] !== field.key) return field;
      return { ...field, label: name.label, title: name.label[language], unit: field.unit ?? name.unit };
    });
  }, [model, data, language, trace]);
  useEffect(() => {
    if (!inspect || trace || disabled) return;
    const controller = new AbortController();
    request("trace", { ...target, reference }, controller.signal)
      .then(result => { if (!controller.signal.aborted) setOrigin({ ...result, key }); })
      .catch(error => { if (!controller.signal.aborted) setOrigin({ reference, key, error: error.localized?.[language] ?? error.message }); });
    return () => controller.abort();
  }, [inspect, key, reference, request, disabled, trace, language]);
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
    try { return await action(); }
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
  const outputPicked = data.targets.length > 0 && data.targets.length === data.picks.length;
  const canMeasure = data.picks.length ? outputPicked && data.picks.length <= 2 : !!measured;
  const selectedGeometry = geometry?.id === reference || geometry?.error ? geometry : null;
  const matched = trace?.status === "resolved" ? fields.filter(field =>
    field.parameterIds.some(id => trace.independent.includes(id))) : [];
  const related = matched.length ? new Set(matched.map(f => f.id)) : data.related;
  const dimensions = [];
  if (labels && panel === "parameters" && (!inspect || trace)) {
    const candidates = fields.filter(f => f.object && ["number", "integer"].includes(f.type) &&
      (!data.selected || related.has(f.id) || f.id === focus));
    const focused = candidates.find(f => f.id === focus);
    const primary = candidates.filter(f => f.published || !project.parameterPanel || matched.includes(f));
    if (focused && !primary.slice(0, 3).includes(focused)) primary.unshift(focused);
    for (const field of primary) {
      const bounds = matched.includes(field) && selectedGeometry?.bounds;
      const anchor = bounds ? { center: bounds.min.map((x,i) => (x + bounds.max[i]) / 2),
        size: bounds.min.map((x,i) => bounds.max[i] - x) } : ranges.find(r => r.id === field.object);
      if (anchor) dimensions.push({ ...field, anchor });
      if (dimensions.length === 3) break;
    }
  }
  const hasChanges = fields.some(f => Object.hasOwn(draft, f.id) && (draft[f.id] === "" ||
    (typeof f.value === "number" ? Number(draft[f.id]) : draft[f.id]) !== f.value));
  return { ...data, fields, measured, outputPicked, canMeasure, related, trace, tracing: inspect && !trace && !disabled, matched, geometry: selectedGeometry,
    view, tr, language, project, draft, setDraft, preview, locked, panel, focus, open, directPick, setDirectPick,
    dimensions, labels, setLabels, update, fit, hasChanges,
    travel: method => publish(method, {}),
    restore: () => update(defaultVisibility(view)),
    hide: o => update({ isolate: null, visibility: { [o.id]: !o.visible } }),
    isolate: o => update({ isolate: view.isolate === o.id ? null : o.id, focused: o.id }),
  };
}
