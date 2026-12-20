import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button, Input, Switch, SegmentedControl, StateDot, Toast, IconWarningOutlineRegular, IconCloseOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import { ErrorDetails } from "./workbench-dialog.jsx";
import { errorDetail, errorKey } from "../shared/errors.js";
import { validDimension } from "../shared/dimensions.js";
import { adjustmentFields, adjustmentRequest } from "../shared/parameter-panel.js";
import { inputBounds, stepValue } from "./dimension-input.js";
import { PreviewReview } from "./change-review.jsx";

function sliderTicks(min, max, integer) {
  const interval = Math.max(integer ? 1 : Number.MIN_VALUE, (max - min) / 10);
  const scale = 10 ** Math.floor(Math.log10(interval));
  const step = [1, 2, 5, 10].map(multiplier => multiplier * scale).find(value => value >= interval);
  if (!Number.isFinite(step)) return [min, max];
  const first = Math.ceil(min / step);
  const decimals = Math.min(100, Math.max(0, -Math.floor(Math.log10(step))));
  const interior = Array.from({ length: 11 }, (_, offset) => Number(((first + offset) * step).toFixed(decimals)))
    .filter(value => value > min && value < max);
  return [...new Set([min, ...interior, max])];
}

function sliderValue(value, min, max, integer) {
  const number = Number(value);
  if (integer || number === min || number === max) return value;
  const decimals = Math.max(0, Math.ceil(Math.log10(10000 / (max - min))));
  if (decimals > 15) return value;
  return String(Math.min(max, Math.max(min, Number(number.toFixed(decimals)))));
}

export function ParameterPanel({ project, canvas, commands, language, disabled, request, previewKey, preview, onPreview, onApplied, onOperation, onClose, t }) {
  const panel = project.parameterPanel;
  const fields = useMemo(() => canvas?.fields ?? adjustmentFields(project), [project, canvas?.fields]);
  const tr = (zh, en) => language === "zh" ? zh : en;
  const [all, setAll] = useState(false);
  const [search, setSearch] = useState("");
  const [local, setLocal] = useState({});
  const overrides = canvas?.draft ?? local;
  const setDraft = canvas?.setDraft ?? setLocal;
  const label = value => value[language === "zh" ? "zh" : "en"];
  const tickListPrefix = useId();
  const initial = useMemo(() => Object.fromEntries(fields.map(field => [field.id, field.value])), [fields]);
  const fieldRanges = useMemo(() => new Map(fields.map(field => {
    const integer = field.type === "integer";
    const { min, max } = inputBounds(field);
    const ticks = Number.isFinite(min) && Number.isFinite(max) && min < max ? sliderTicks(min, max, integer) : null;
    return [field.id, { integer, min, max, ticks }];
  })), [fields]);
  const draft = useMemo(() => ({ ...initial, ...overrides }), [initial, overrides]);
  const [error, setError] = useState(null);
  const [autoPreview, setAutoPreview] = useState(true), [previewing, setPreviewing] = useState(false), [applying, setApplying] = useState(false);
  const failed = error && project.design?.featureModel?.features.find(f => f.id === error.featureId);
  const failure = error => ({ key: error.uiKey || errorKey(error.message), detail: errorDetail(error), featureId: error.details?.featureId });
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState(null);
  const panelElement = useRef(null), inputElements = useRef(new Map());
  const submitting = useRef(false), dragPointer = useRef(null);
  const previewJob = useRef({ input: null, started: null, frame: null, controller: null });
  const locked = disabled || applying;
  const [reviewedInput, setReviewedInput] = useState(null);
  const values = useMemo(() => Object.fromEntries(fields.map(field => [field.id,
    field.type === "number" || field.type === "integer" ? draft[field.id] === "" ? null : Number(draft[field.id]) : draft[field.id],
  ])), [draft, fields]);
  const previewInput = useMemo(() => ({ values, interactive: dragging }), [values, dragging]);
  const current = reviewedInput === previewInput ? preview : null;
  const checkFailed = current?.validation?.passed === false;
  const dirty = fields.some(field => values[field.id] !== initial[field.id]);
  const invalidField = fields.find(field => (field.type === "number" || field.type === "integer")
    && !validDimension(field, values[field.id]));
  const related = canvas?.selected && canvas.related.size > 0;
  const primary = fields.filter(f => !canvas?.tracing && (related ? canvas.related.has(f.id) : f.published || !panel));
  const term = search.trim().toLowerCase();
  const groups = new Map();
  const candidates = fields.filter(f => invalidField === f || values[f.id] !== initial[f.id] || canvas?.focus === f.id ||
    (term ? [label(f.label), f.key, ...f.parameterIds].join(" ").toLowerCase().includes(term) : all || primary.includes(f)));
  for (const field of candidates) {
    const group = field.group ? label(field.group) : related && !all ? null : field.partGroup;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(field);
  }
  const visible = [...groups.values()].flat();
  const headings = new Map([...groups].map(([group, items]) => [items[0], group]));
  useEffect(() => {
    const node = inputElements.current.get(canvas?.focus);
    if (node) { node.focus(); node.select(); }
  }, [canvas?.focus]);
  useEffect(() => { setSearch(""); setAll(false); }, [canvas?.selected?.id, canvas?.targets[0]?.reference]);
  useEffect(() => {
    const endDrag = event => {
      if (dragPointer.current === null || (event.type !== "blur" && event.pointerId !== dragPointer.current)) return;
      dragPointer.current = null;
      setDragging(false);
    };
    window.addEventListener("pointerup", endDrag, true);
    window.addEventListener("pointercancel", endDrag, true);
    window.addEventListener("blur", endDrag);
    return () => {
      window.removeEventListener("pointerup", endDrag, true);
      window.removeEventListener("pointercancel", endDrag, true);
      window.removeEventListener("blur", endDrag);
    };
  }, []);
  const stopPreview = useCallback(() => {
    const job = previewJob.current;
    job.input = null;
    job.started = null;
    cancelAnimationFrame(job.frame);
    job.frame = null;
    job.controller?.abort();
    onPreview(null);
  }, [onPreview]);
  const schedulePreview = useCallback(function schedule() {
    const job = previewJob.current;
    if (job.frame !== null || job.controller || !job.input || job.input === job.started) return;
    job.frame = requestAnimationFrame(async () => {
      job.frame = null;
      const input = job.input;
      if (!input || input === job.started) return;
      const controller = new AbortController();
      job.controller = controller;
      job.started = input;
      setPreviewing(true);
      try {
        const { method, args } = adjustmentRequest(project, fields, input.values, language, false, input.interactive);
        const design = await request(method, args, controller.signal);
        if (!controller.signal.aborted && job.input === input) {
          setError(null);
          setReviewedInput(input);
          onPreview({ key: previewKey, design });
        }
      } catch (error) {
        if (!controller.signal.aborted && job.input === input) {
          onPreview(null);
          setError(failure(error));
        }
      } finally {
        job.controller = null;
        if (panelElement.current) {
          setPreviewing(false);
          schedule();
        }
      }
    });
  }, [request, project, fields, language, previewKey, onPreview]);
  useLayoutEffect(() => stopPreview, [stopPreview]);
  useLayoutEffect(() => {
    if (!autoPreview || locked || !dirty || invalidField) {
      stopPreview();
      return;
    }
    previewJob.current.input = previewInput;
    schedulePreview();
  }, [autoPreview, locked, dirty, invalidField, previewInput, schedulePreview, stopPreview]);
  const change = (key, value) => {
    setDraft(current => current[key] === value ? current : { ...current, [key]: value }); setError(null); setNotice(null);
  };
  const apply = async () => {
    if (locked || !dirty || submitting.current || checkFailed) return;
    if (invalidField) {
      const value = values[invalidField.id];
      const { min, max, exclusiveMin, exclusiveMax } = invalidField;
      const key = !Number.isFinite(value) ? "parameterNumberRequired"
        : invalidField.type === "integer" && !Number.isInteger(value) ? "parameterIntegerRequired"
        : value < min ? "parameterMinimum" : value > max ? "parameterMaximum"
        : value <= exclusiveMin ? "parameterAbove" : value >= exclusiveMax ? "parameterBelow" : "parameterNonzero";
      setNotice({ id: crypto.randomUUID(), text: t(key, { name: label(invalidField.label), min, max, exclusiveMin, exclusiveMax }) });
      inputElements.current.get(invalidField.id)?.focus();
      return;
    }
    stopPreview();
    submitting.current = true; setApplying(true); setError(null);
    onOperation({ phase: "working" });
    let saved = false;
    try {
      const { method, args } = adjustmentRequest(project, fields, values, language, true, false);
      const result = await request(method, args);
      saved = true;
      onOperation({ phase: "done", revision: result.head });
      await onApplied(project);
    } catch (error) {
      if (!saved) onOperation({ phase: "error", error: errorDetail(error) });
      setError(failure(error));
    } finally {
      submitting.current = false;
      setApplying(false);
    }
  };
  return <section ref={panelElement} id="mc-parameter-panel" className={"mc-parameter-panel mc-panel" + (canvas ? " mc-canvas-panel" : "")} aria-label={t("parameterPanel")} aria-busy={applying}>
    <header className="mc-view-header">
      <strong>{related && !all ? canvas.selected.name : panel ? label(panel.title) : tr("调整尺寸","Adjust dimensions")}</strong><span className="mc-parameter-version" aria-live="polite">v{project.head}{autoPreview && (current ? ` · ${t("previewParameters")}` : previewing ? ` · ${t("previewingParameters")}` : "")}</span>
      <Button variant="ghost" size="sm" icon={<IconCloseOutlineRegular size={14} />} disabled={applying} aria-label={t("close")} onClick={onClose} />
    </header>
    {canvas && <div className="mc-canvas-line">
      {fields.length > 5 && <Input value={search} placeholder={tr("搜索尺寸","Search dimensions")} onChange={event => setSearch(event.target.value)} />}
      {primary.length < fields.length && <Button size="sm" variant="ghost" aria-pressed={all}
        onClick={() => { setSearch(""); setAll(!all); }}>{all ? tr("常用尺寸","Main dimensions") : tr("全部尺寸","All dimensions")}</Button>}
      <Button size="sm" variant="ghost" aria-pressed={canvas.labels} onClick={() => canvas.setLabels(!canvas.labels)}>{tr("画布标注","Canvas labels")}</Button>
    </div>}
    <div className="mc-panel-scroll">
    {canvas?.tracing && !all && !term && <StateDot state="ongoing" />}
    {error && <div className="mc-geometry-error" role="alert">
      <p>{t(error.key)}{failed && " · " + failed.name}</p><ErrorDetails detail={error.detail} t={t} />
      {canvas && failed && <Button size="sm" variant="outline" disabled={locked}
        onClick={() => commands("history", failed.id)}>{tr("放弃草稿并编辑特征","Discard draft and edit feature")}</Button>}
    </div>}
    <form id="mc-dimension-form" noValidate onSubmit={event => { event.preventDefault(); apply(); }}>
      <fieldset disabled={locked}>
        {visible.map((field, index) => {
          const id = `mc-parameter-${index}`, title = label(field.label);
          const tickListId = `${tickListPrefix}-ticks-${index}`;
          const group = headings.get(field);
          const { integer, min, max, ticks } = fieldRanges.get(field.id);
          const inputStep = field.step ?? (integer ? 1 : "any");
          return <React.Fragment key={field.id}>
            {group && <strong className="mc-parameter-group">{group}</strong>}
            <div className="mc-parameter-row" data-changed={values[field.id] !== field.value || undefined}>
              <label htmlFor={field.type === "number" || field.type === "integer" ? id : undefined}>{title}</label>
              {field.type === "toggle" ? <Switch checked={draft[field.id]} onChange={value => change(field.id, value)} label={title} disabled={locked} />
                : field.type === "choice" ? <div className="mc-parameter-options"><SegmentedControl id={id} label={title} disabled={locked}
                  value={String(field.options.findIndex(option => option.value === draft[field.id]))}
                  options={field.options.map((option, i) => ({ value: String(i), label: label(option.label) }))}
                  onChange={value => change(field.id, field.options[Number(value)].value)} /></div>
                  : <div className="mc-parameter-number"><Input id={id} type="number" required min={min} max={max}
                    ref={element => { if (element) inputElements.current.set(field.id, element); else inputElements.current.delete(field.id); }}
                    aria-invalid={invalidField?.id === field.id || undefined}
                    step={inputStep} value={draft[field.id]} aria-label={title}
                    onKeyDown={event => {
                      if (event.key === "Escape") { event.stopPropagation(); change(field.id, field.value); }
                      if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
                      event.preventDefault();
                      const value = validDimension(field, values[field.id]) ? values[field.id] : field.value;
                      change(field.id, stepValue(value, { ...field, step: field.step ?? 1 }, event.key === "ArrowDown" ? -1 : 1));
                    }}
                    onChange={event => change(field.id, event.target.value)} />{field.unit && <span>{field.unit}</span>}</div>}
              {ticks && <>
                <input className="mc-view-slider mc-parameter-slider" type="range" min={min} max={max}
                  step={integer ? 1 : "any"} list={tickListId}
                  value={values[field.id] ?? field.value} aria-label={title}
                  onPointerDown={event => {
                    if (event.button !== 0 || !event.isPrimary) return;
                    dragPointer.current = event.pointerId;
                    setDragging(true);
                  }}
                  onChange={event => {
                    const next = sliderValue(event.target.value, min, max, integer);
                    if (validDimension(field, Number(next))) change(field.id, next);
                  }} />
                <datalist id={tickListId}>{ticks.map(value => <option key={value} value={value} />)}</datalist>
              </>}
            </div>
          </React.Fragment>;
        })}
        {canvas && <Button type="button" variant="ghost" size="sm" disabled={dirty}
          onClick={() => commands("parameters")}>{tr("参数与公式","Parameters and formulas")}</Button>}
      </fieldset>
    </form>
    </div>
    <PreviewReview preview={current} tr={tr} language={language} />
    <div className="mc-parameter-actions">
      <div className="mc-parameter-auto-preview">
        <Switch checked={autoPreview} disabled={locked} label={t("previewParameters")} onChange={enabled => {
          previewJob.current.started = null;
          setAutoPreview(enabled);
          setError(null);
        }} />
        <span>{t("previewParameters")}</span>
      </div>
      <Button type="button" variant="ghost" size="sm" disabled={locked || !dirty} onClick={() => { setDraft({}); setError(null); setNotice(null); }}>{t("resetParameters")}</Button>
      <Button type="submit" form="mc-dimension-form" variant="primary" size="sm" disabled={locked || !dirty || checkFailed}
        icon={applying ? <StateDot state="ongoing" /> : undefined}>{t(applying ? "applyingParameters" : "applyParameters")}</Button>
    </div>
    {notice && <Toast key={notice.id} text={notice.text} icon={<IconWarningOutlineRegular />} anchor={panelElement.current} onDone={() => setNotice(null)} />}
  </section>;
}
