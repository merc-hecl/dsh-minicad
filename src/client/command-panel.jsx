import { fields, title, Picker, issueLabel } from "./command-fields.jsx";
import { FeatureRepair } from "./feature-repair.jsx";
import { accepts, commandContext, dependenciesOf, issuesFor, objectRef, selectionRef, supportsTopology } from "../shared/design.js";
import { adjustmentFields } from "../shared/parameter-panel.js";
import { validDimension } from "../shared/dimensions.js";
import { ObjectMetadata, ParameterTools } from "./engineering-controls.jsx";
import { Delivery } from "./delivery.jsx";
import { Inspections } from "./inspections.jsx";
import { SketchEditor } from "./sketch-editor.jsx";
import { constrained } from "../shared/sketch.js";
import { isDrill } from "../shared/feature-dimensions.js";
import { DesignTree, ObjectProperties, Timeline } from "./design-controls.jsx";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Button, Input, Switch, Tooltip, DisclosureRow, IconCloseOutlineRegular, IconChevronLeftOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import { downloadBlob } from "./download.js";
import { ExternalChanges, PreviewReview } from "./change-review.jsx";
import { AssemblyPanel, MemberFields } from "./assembly.jsx";
import { externalEdit, ExternalFields, sourceFiles } from "./external.jsx";

const catalogs = new WeakMap();
const groups = { datum: "基准", part: "零件", assembly: "装配", sketch: "草图", curve: "曲线", surface: "曲面", sheetmetal: "钣金", deform: "变形",
  select: "选择", measure: "测量", mold: "模具", picture: "图像", files: "文件" };
const scalar = text => text.startsWith("=") ? { parameter: text.slice(1) } : Number(text);
const geometry = type => /^(part|shape|mesh|sketch|curve|edge|face|surface|wire)(es|s)?$/.test(type);
const depth = { number: 0, int: 0, vector: 1, numbers: 1, points: 2, pairs: 2, grid: 3 };
const delimiters = ["", ", ", "; ", " | "];
const display = value => value?.parameter ? "=" + value.parameter : String(value ?? "");
function format(value, n) {
  return n && Array.isArray(value) ? value.map(item => format(item, n - 1)).join(delimiters[n]) : display(value);
}
function parse(text, n) {
  if (n) return text.split(delimiters[n].trim()).map(item => parse(item.trim(), n - 1));
  if (!text || (!text.startsWith("=") && !Number.isFinite(Number(text)))) throw Error("∅ " + text);
  return scalar(text);
}

function geometryOptions(objects, features, field, tr) {
  const options = [];
  for (const obj of objects.filter(obj => accepts(field, obj.type))) {
    if (obj.selection && field.multiple && obj.item === 0) {
      const name = features.find(f => f.id === obj.ref)?.name ?? obj.ref;
      options.push({ id: JSON.stringify("@" + obj.ref), label: name + " · " + tr("全部", "All") });
    }
    options.push({ id: JSON.stringify(objectRef(obj)), label: obj.name + " · " + obj.ref });
  }
  return options;
}

function ReferenceInput({ field, value, change, objects, features, picks, editing, tr }) {
  const { type } = field;
  const items = geometryOptions(objects, features, field, tr);
  const values = value ? [value].flat() : [];
  const multi = type.endsWith("s");
  const ordered = values.length > 1 && ["sections", "rails"].includes(field.key);
  const selected = picks.filter(pick => supportsTopology(objects.find(obj => obj.id === pick.object)) && accepts(field, pick.kind === "edges" ? "Edge" : "Face"));
  function append(refs) {
    const key = ref => JSON.stringify(ref?.index != null ? { ...ref, scope: undefined } : ref);
    const next = new Map(values.map(ref => [key(ref), ref]));
    for (const ref of refs) if (!next.has(key(ref))) next.set(key(ref), ref);
    change(multi ? [...next.values()] : refs[0]);
  }
  function setScope(i, scope) {
    const next = values.map((ref, index) => i === index ? { ...ref, scope } : ref);
    change(Array.isArray(value) ? next : next[0]);
  }
  function move(from, to) {
    const next = [...values];
    next.splice(to, 0, ...next.splice(from, 1));
    change(next);
  }
  return <div className="mc-command-stack">
    {values.map((ref, i) => {
      const indexed = ref.index != null && ["faces", "edges"].includes(ref.kind);
      const face = ref.kind === "faces";
      const path = Array.isArray(value) ? field.key + "." + i : field.key;
      const trace = editing?.evolution?.find(t => t.path === path && t.ref === ref.ref && t.kind === ref.kind && t.index === ref.index);
      const indices = indexed && (trace?.indices ?? [ref.index]).map(n => "#" + (n + 1)).join(", ");
      const label = indexed ? [ref.ref, (face ? tr("面", "Face") : tr("边", "Edge")) + " " + indices].join(" · ") :
        items.find(item => item.id === JSON.stringify(ref))?.label || (typeof ref === "string" ? ref :
          [ref.ref, ref.kind, ref.selector && JSON.stringify(ref.selector), ref.derivedFrom && JSON.stringify(ref.derivedFrom),
            ref.newSince && JSON.stringify(ref.newSince)].filter(Boolean).join(" · "));
      return <div className="mc-reference-input" key={i}>
        <Button type="button" variant="ghost" size="sm" aria-label={tr("移除", "Remove") + " · " + label}
          onClick={() => change(multi && values.length > 1 ? values.filter((_, index) => index !== i) : undefined)}>
          <span>{ordered && (i + 1) + " · "}{label}</span> ×
        </Button>
        {ordered && <div className="mc-reference-order">
          <Button type="button" variant="ghost" size="sm" disabled={i === 0}
            aria-label={tr("上移", "Move up") + " · " + label} onClick={() => move(i, i - 1)}>↑</Button>
          <Button type="button" variant="ghost" size="sm" disabled={i === values.length - 1}
            aria-label={tr("下移", "Move down") + " · " + label} onClick={() => move(i, i + 1)}>↓</Button>
        </div>}
        {multi && indexed && <Picker value={ref.scope ?? "single"} onChange={scope => setScope(i, scope)}
          items={[{ id: "single", label: face ? tr("单个面", "Single face") : tr("单条边", "Single edge") },
            { id: "region", label: face ? tr("整个区域", "Entire region") : tr("全部同源边", "All related edges") }]} />}
      </div>;
    })}
    <Picker label={tr("选择对象", "Select object")} items={items} onChange={id => append([JSON.parse(id)])} />
    {!!selected.length && <Button type="button" variant="outline" size="sm"
      onClick={() => append(selected.map(selectionRef))}>
      {tr("引用所选", "Use selection")} · {selected.length}
    </Button>}
  </div>;
}

function Field({ field, value, change, context }) {
  const { tr, parameters, files } = context;
  const { key, type } = field;
  const label = tr(fields[key], title(key));
  if (type === "members") return <MemberFields members={value} features={context.features} change={change} tr={tr} />;
  if (type === "mates") return <small>{value.map(m => m.id).join(" · ")}</small>;
  if (key === "sharpCorners" || key === "smooth") {
    const corners = key === "sharpCorners";
    return <Picker label={label} value={value == null ? "auto" : String(value)}
      items={[{ id: "auto", label: tr("自动", "Automatic") },
        { id: "true", label: corners ? tr("尖角", "Sharp") : tr("三次", "Cubic") },
        { id: "false", label: corners ? tr("圆角", "Round") : tr("二次", "Quadratic") }]}
      onChange={id => change(id === "auto" ? undefined : id === "true")} />;
  }
  if (type === "bool") return <Switch label={label} checked={!!value} onChange={change} />;
  if (geometry(type)) return <ReferenceInput {...context} field={field} value={value} change={change} />;
  const datums = context.objects.filter(obj => accepts(field, obj.type)).map(obj => ({ id: "@" + obj.ref, label: obj.name }));
  const point = context.picks.at(-1)?.point;
  if (type === "axis" || type === "plane") {
    const options = type === "axis" ? ["X", "Y", "Z"] : ["XY", "XZ", "YZ", "YX", "ZX", "ZY"];
    const custom = typeof value === "object";
    const keys = type === "axis" ? ["origin", "direction"] : ["origin", "normal", "xDir"];
    return <div className="mc-command-stack">
      <Picker value={custom ? "custom" : value} label={label}
        items={[...datums, ...options.map(id => ({ id, label: id })), { id: "custom", label: tr("自定义", "Custom") }]}
        onChange={id => change(id === "custom" ? {} : id)} />
      {custom && keys.map(name => <Input key={name} placeholder={tr(fields[name] || (name === "normal" ? "法向" : "X 方向"), title(name))}
        value={value[name] ?? ""} onChange={e => change({ ...value, [name]: e.target.value })} />)}
    </div>;
  }
  return <div className="mc-command-stack">
    <Input aria-label={label} value={value ?? ""} placeholder={({
      vector: "X, Y, Z", numbers: "1, 2, 3", points: "0,0; 10,0; 10,5", grid: "0,0,0; 0,1,0 | 1,0,0; 1,1,0",
      pairs: "0,2; 0.5,4; 1,2", file: "resources/…",
    })[type]} onChange={e => change(e.target.value)} />
    {type === "vector" && !!datums.length && <Picker value={value} label={tr("基准点", "Datum point")} items={datums} onChange={change} />}
    {point && ["vector", "points"].includes(type) && <Button size="sm" variant="outline"
      onClick={() => change((type === "points" && value ? value + "; " : "") + format(point, 1))}>{tr("取点", "Use point")}</Button>}
    {depth[type] === 0 && !!parameters.length && <Picker label={tr("绑定参数", "Bind parameter")}
      items={parameters.map(p => ({ id: p.id, label: p.id + " · " + p.value }))} onChange={id => change("=" + id)} />}
    {type === "file" && !!files.length && <Picker label={tr("设计文件", "Design file")}
      items={files.map(f => ({ id: f.path, label: f.path }))} onChange={change} />}
  </div>;
}

function convert(field, value, editing) {
  if (value == null || value === "") return undefined;
  if (field.type === "members") return value.map(({ id, ref, name, translation, rotation }) => {
    const member = { id, ref };
    if (name?.trim()) member.name = name.trim();
    for (const [key, pose] of Object.entries({ translation, rotation })) {
      if (!pose) continue;
      member[key] = editing ? format(pose, 1) : parse(pose, 1);
      if (!editing && member[key].length !== 3) throw Error(id + " · XYZ");
    }
    return member;
  });
  if (field.type === "vector" && typeof value === "string" && value.startsWith("@")) return value;
  if (Object.hasOwn(depth, field.type)) return editing ? format(value, depth[field.type]) : parse(value, depth[field.type]);
  if (["axis", "plane"].includes(field.type) && typeof value === "object")
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== "").map(([k, v]) => [k, editing ? format(v, 1) : parse(v, 1)]));
  return value;
}

function convertFields(spec, values, editing) {
  return Object.fromEntries(spec.fields.map(field => [field.key, convert(field, values[field.key], editing)]).filter(([, v]) => v !== undefined));
}

function drillOptions(draft, tr) {
  const position = draft.face !== undefined ? "face" : draft.plane !== undefined ? "plane" : "top";
  const recess = draft.boreDiameter !== undefined ? "bore" : draft.sinkDiameter !== undefined ? "sink" : "plain";
  const blind = draft.depth !== undefined;
  const menus = [
    { label: tr("定位", "Placement"), value: position, items: [
      { id: "top", label: tr("顶部 · XY", "Top · XY") }, { id: "face", label: tr("选定面", "Selected face") },
      { id: "plane", label: tr("基准面", "Plane") }],
      patch: id => ({ face: id === "face" ? "" : undefined, plane: id === "plane" ? "" : undefined }) },
    { label: tr("孔型", "Profile"), value: recess, items: [
      { id: "plain", label: tr("直孔", "Straight") }, { id: "bore", label: tr("柱形沉孔", "Counterbore") },
      { id: "sink", label: tr("锥形沉孔", "Countersink") }],
      patch: id => ({ boreDiameter: id === "bore" ? "" : undefined, boreDepth: id === "bore" ? "" : undefined,
        sinkDiameter: id === "sink" ? "" : undefined, angle: id === "sink" ? "90" : undefined }) },
    { label: tr("终止条件", "Extent"), value: blind ? "blind" : "through", items: [
      { id: "through", label: tr("贯穿", "Through") }, { id: "blind", label: tr("盲孔", "Blind") }],
      patch: id => ({ depth: id === "blind" ? "" : undefined }) },
  ];
  const enabled = { face: position === "face", plane: position === "plane", depth: blind, boreDiameter: recess === "bore",
    boreDepth: recess === "bore", sinkDiameter: recess === "sink", angle: recess === "sink" };
  return { menus, enabled };
}

export function CommandPanel({ tab, setTab, project, language, request, disabled, onApplied, onOperation, onClose, onSketchSaved, preview, onPreview, workspace, commandKeys, onPicking, adjustDimensions, t }) {
  const tr = (zh, en) => language === "zh" ? zh : en;
  const [commands, setCommands] = useState(() => catalogs.get(request) ?? []);
  const active = useRef(false);
  const searchInput = useRef(null);
  const [selectedStep, setSelectedStep] = useState(project.design?.featureModel?.rollback);
  const [advanced, setAdvanced] = useState(false);
  const [componentsOpen, setComponentsOpen] = useState(false);
  const [showMissing, setShowMissing] = useState(false);
  const [parameterPage, setParameterPage] = useState("list");
  const [parameterSearch, setParameterSearch] = useState("");
  const [derivedOpen, setDerivedOpen] = useState(false);
  const [operationsOpen, setOperationsOpen] = useState(false);
  const [group, setGroup] = useState("part"), [search, setSearch] = useState("");
  const [spec, setSpec] = useState(null), [editing, setEditing] = useState(null);
  const sketchMode = tab === "sketch" || constrained(spec?.id);
  const [name, setName] = useState(""), [draft, setDraft] = useState({});
  const [parameter, setParameter] = useState(""), [expression, setExpression] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [result, setResult] = useState(null);
  const model = project.design?.featureModel;
  const [initial, setInitial] = useState([]);
  const features = model?.features ?? [], parameters = model?.parameters ?? initial;
  const controls = useMemo(() => adjustmentFields(project), [project]);
  const binding = id => controls.find(f => f.parameterIds.includes(id));
  const view = project.context;
  const { update, scene, setManipulator } = workspace;
  const picks = view.selection;
  const [details, setDetails] = useState(null);
  const [pending, setPending] = useState(null);
  const [component, setComponent] = useState("root");
  const [live, setLive] = useState(true);
  const [dimension, setDimension] = useState("");
  const [paused, setPaused] = useState(false);
  const target = { projectId: project.id, modelFile: project.modelFile, expectedRevision: project.head };
  const components = [{ id: "root", name: tr("设计", "Design") }, ...model?.components ?? []];
  const pageTitle = {
    catalog: tr("CAD 命令", "CAD commands"),
    history: tr("建模历史", "Modeling history"),
    assembly: tr("装配与明细表", "Assembly and BOM"),
    parameters: tr("参数与公式", "Parameters and formulas"),
    properties: tr("对象属性", "Object properties"),
    delivery: tr("导出与交接", "Export and handoff"),
    inspections: tr("工程检查与反馈", "Checks and feedback"),
  }[tab];
  const picksGeometry = tab === "assembly" && !spec || !!spec?.fields.some(field => geometry(field.type) || ["points", "vector"].includes(field.type));
  useEffect(() => {
    onPicking(picksGeometry);
    return () => onPicking(false);
  }, [picksGeometry, onPicking]);
  const label = item => tr(item.label.zh, item.label.en);
  const locked = disabled || busy;
  const activeIndex = features.findIndex(item => item.id === editing?.id);
  const available = activeIndex < 0 ? features : features.slice(0, activeIndex);
  const objects = view.objects.filter(obj => obj.ref === "base" || available.some(f => f.id === obj.ref));
  const context = { tr, objects, features: available, editing, picks: picks.filter(p => objects.some(obj => obj.id === p.object)),
    parameters, files: sourceFiles(project.referenceFiles ?? [], spec?.id) };
  const states = useMemo(() => new Map(commands.map(cmd =>
    [cmd.id, commandContext(cmd, view, features, null)])), [commands, view, model]);
  const featureById = id => features.find(f => f.id === id);
  const commandById = id => commands.find(cmd => cmd.id === id);
  const openFeature = feature => choose(commandById(feature.command), feature);
  const drill = spec && isDrill(spec.id) && drillOptions(draft, tr);
  const visibleFields = drill ? spec.fields.filter(f => drill.enabled[f.key] !== false)
    .map(f => drill.enabled[f.key] ? { ...f, required: true } : f) : spec?.fields;
  useEffect(() => {
    const controller = new AbortController();
    active.current = true;
    if (!catalogs.has(request)) request("commands", { details: true }, controller.signal).then(items => {
      if (controller.signal.aborted) return;
      catalogs.set(request, items);
      setCommands(items);
    }).catch(e => {
      if (!controller.signal.aborted) setError(e.message);
    });
    return () => { active.current = false; controller.abort(); onPreview(null); };
  }, [request, onPreview]);

  function reset() {
    setPending(null);
    setDetails(null);
    setResult(null);
    setError("");
    onPreview(null);
  }
  function navigate(value) {
    reset();
    if (view.editing) update({ editing: null });
    setSpec(null);
    setEditing(null);
    if (value === "parameters") setParameterPage("list");
    setTab(value);
  }
  function openParameter(p) {
    navigate("parameters");
    setAdvanced(!p || !binding(p.id));
    setParameterPage(p ? "detail" : "create");
    setParameter(p?.id ?? "");
    setExpression(p && !binding(p.id) ? String(p.definition.expression ?? p.definition) : "");
  }
  function choose(item, feature, external = false) {
    if (!item) return;
    reset();
    setAdvanced(false);
    setOperationsOpen(false);
    setEditing(feature);
    setSpec(item);
    setName(feature?.name ?? label(item));
    if (!external && view.editing !== (feature?.id ?? null)) update({ editing: feature?.id ?? null });
    setComponent(feature?.component ?? view.component);
    setPaused(!!feature);
    setDimension(item.fields.find(f => f.type === "number")?.key ?? "");
    setDraft(convertFields(item, feature?.inputs ?? states.get(item.id).inputs, true));
  }
  useEffect(() => {
    if (tab === "sketch") return;
    if (view.editing && commands.length) {
      const feature = featureById(view.editing);
      if (feature && feature.id !== editing?.id) choose(commandById(feature.command), feature, true);
    } else if (editing) navigate(tab);
  }, [view.editing, commands, tab]);

  async function run(payload, summary, method = "execute", previewKind) {
    if (locked) return;
    reset();
    const applying = method !== "execute" || !!payload.operations && payload.commit !== false;
    setPaused(true);
    setBusy(true);
    if (applying) onOperation({ phase: "working" });
    try {
      if (applying && payload.operations && preview?.review?.external) {
        const operations = payload.operations.map(op => {
          if (op.op !== "update_external" || !op.file) return op;
          const source = preview.review.external.find(item => item.id === op.id && item.file === op.file);
          return source ? { ...op, expectedSha256: source.sha256 } : op;
        });
        payload = { ...payload, operations };
      }
      const response = await request(method, { ...target, ...payload, scene: payload.commit === false, summary });
      if (response.results) {
        const [item] = response.results;
        setResult(item);
        if (item.data && spec.output !== "png") download(item);
      } else if (response.committed || method !== "execute") {
        if (active.current) onOperation({ phase: "done", revision: response.head });
        if (sketchMode) onSketchSaved();
        await onApplied(project);
      } else if (active.current) {
        if (previewKind) setPending({ operations: payload.operations, summary, kind: previewKind, details, error });
        onPreview(response);
      }
    } catch (failure) {
      const message = failure.localized?.[language] || failure.message;
      setDetails({ ...failure.details, operations: payload.operations });
      setError(message);
      if (active.current && applying) onOperation({ phase: "error", error: message });
    } finally { setBusy(false); }
  }
  function download(item) {
    const data = Uint8Array.from(atob(item.data), c => c.charCodeAt(0));
    downloadBlob(new Blob([data]), item.name);
  }
  function commandPlan() {
    if (!spec || sketchMode) return {};
    try {
      const inputs = convertFields({ fields: visibleFields }, draft, false);
      const resolved = { ...inputs };
      for (const [key, value] of Object.entries(inputs)) {
        if (!value?.parameter) continue;
        const p = parameters.find(item => item.id === value.parameter);
        resolved[key] = typeof p?.value === "string" ? undefined : p?.value;
      }
      const issues = issuesFor({ ...spec, fields: visibleFields }, resolved).filter(issue =>
        !initial.some(p => p.id === inputs[issue.key]?.parameter && typeof p.value === "string"));
      const call = { command: spec.id, inputs };
      let n = features.length + 1;
      while (featureById("f" + n)) n++;
      const feature = { op: "upsert", id: editing?.id ?? "f" + n, component, name: name.trim() || label(spec), ...call };
      const operations = [...initial.map(({ id, definition }) => ({ op: "set_parameter", id, value: definition })), feature];
      const edit = externalEdit(editing, draft);
      if (edit) {
        feature.inputs = editing.inputs;
        operations.push(edit);
        if (edit.parameters?.some(p => !p.expression)) return { invalid: tr("原生参数不能为空", "Empty native parameter") };
      }
      return { call, operations, issues, valid: issues.length === 0, summary: feature.name };
    } catch (failure) { return { invalid: failure.message }; }
  }
  const plan = commandPlan();
  function submit(commit, saveSelection = false) {
    if (!plan.valid) return;
    if (spec.mode !== "feature" && !saveSelection && !editing) return run({ requests: [plan.call] }, label(spec));
    return run({ operations: plan.operations, commit }, plan.summary);
  }
  function modify(patch) {
    reset();
    setPaused(false);
    setDraft(previous => ({ ...previous, ...patch }));
  }
  const previewKey = !locked && !paused && live && plan.valid && spec.mode === "feature" ? JSON.stringify(plan.operations) : null;
  const previewJob = useRef({ next: null, controller: null });
  useEffect(() => {
    const job = previewJob.current;
    if (!previewKey) {
      job.next = null;
      job.controller?.abort();
      onPreview(null);
      return;
    }
    job.next = { command: spec.id, operations: plan.operations };
    async function schedule() {
      if (job.controller || !job.next || !active.current) return;
      const input = job.next;
      job.next = null;
      const controller = job.controller = new AbortController();
      try {
        const result = await request("execute", { ...target, operations: input.operations, commit: false, scene: true }, controller.signal);
        if (!controller.signal.aborted && !job.next) {
          setError("");
          setDetails(null);
          onPreview(result);
        }
      } catch (failure) {
        if (controller.signal.aborted || job.next) return;
        onPreview(null);
        setDetails({ ...failure.details, operations: input.operations });
        setError(failure.localized?.[language] || failure.message);
      } finally {
        job.controller = null;
        if (job.next) requestAnimationFrame(schedule);
      }
    }
    const frame = requestAnimationFrame(schedule);
    return () => cancelAnimationFrame(frame);
  }, [previewKey, request, onPreview]);
  useEffect(() => () => previewJob.current.controller?.abort(), []);

  const body = draft.body || draft.profile;
  const anchor = scene?.ranges.find(o => body && JSON.stringify(objectRef(o)) === JSON.stringify(body))
    ?? scene?.ranges.find(o => editing && o.ref === editing.id && !body)
    ?? scene?.ranges.find(o => o.id === view.active);
  useEffect(() => {
    if (!anchor || locked || pending || sketchMode || spec?.mode !== "feature") { setManipulator(null); return; }
    const transform = ["part.translate", "part.rotate"].includes(spec.id);
    const field = spec.fields.find(f => f.key === dimension);
    const key = transform ? spec.id === "part.translate" ? "by" : "angle" : dimension;
    setManipulator(key ? { center: anchor.center, command: spec.id, value: draft[key] ?? "", axis: draft.axis, key,
      label: tr(fields[key], title(key)), unit: field?.unit, modify } : null);
    return () => setManipulator(null);
  }, [anchor, locked, pending, spec, sketchMode, draft, dimension, language, setManipulator]);

  function change(op, text, extra) {
    const review = op === "rebind" || downstream.length > 0 && ["move", "suppress", "remove_feature"].includes(op);
    return <Button type="button" size="sm" variant="ghost" disabled={locked}
      onClick={() => run({ operations: [{ op, id: editing.id, ...extra }], commit: !review }, text + " · " + editing.name,
        "execute", review ? "edit" : undefined)}>{text}</Button>;
  }
  function setValue(commit) {
    const value = Number.isFinite(Number(expression)) ? Number(expression) : { expression };
    if (!project.head) {
      setInitial([...initial.filter(p => p.id !== parameter.trim()), { id: parameter.trim(), definition: value, value: value.expression ?? value }]);
      setExpression("");
      setParameter("");
      setParameterPage("list");
      return;
    }
    run({ operations: [{ op: "set_parameter", id: parameter.trim(), value }], commit }, parameter + " = " + expression);
  }
  const filtered = commands.filter(item => search.trim()
    ? [item.id, item.label.zh, item.label.en].some(text => text.toLowerCase().includes(search.trim().toLowerCase()))
    : item.id.startsWith(group + "."));
  const write = spec?.mode === "feature" || editing;
  const selectedParameter = parameterPage === "detail" && parameters.find(item => item.id === parameter);
  const control = selectedParameter && binding(parameter);
  const searchTerm = parameterSearch.trim().toLowerCase();
  const matching = parameters.filter(p => [p.id, binding(p.id)?.label[language], p.definition.expression]
    .join(" ").toLowerCase().includes(searchTerm));
  const derived = matching.filter(p => !Number.isFinite(p.definition));
  const parameterRow = p => {
    const field = binding(p.id);
    return <Button key={p.id} variant="ghost" size="sm" className="mc-command-row" onClick={() => openParameter(p)}>
      <span title={p.id}>{field?.label[language] && field.parameterIds.length === 1 ? field.label[language] : p.id}</span>
      <small>{p.value} {field?.unit ?? p.unit}</small>
    </Button>;
  };
  const activeObject = view.objects.find(item => item.id === view.active);
  const parameterField = project.dimensionFields?.find(field => field.id === parameter.trim());
  const invalidValue = parameterField && expression.trim() && Number.isFinite(Number(expression)) &&
    !validDimension(parameterField, Number(expression));
  const canSet = parameter.trim() && expression.trim() && !invalidValue &&
    !(parameterPage === "create" && parameters.some(p => p.id === parameter.trim())) &&
    !(control && Number.isFinite(Number(expression)));
  const limits = control || parameterField;
  const limitText = limits && [[">", limits.exclusiveMin], ["≥", limits.min], ["<", limits.exclusiveMax], ["≤", limits.max],
    ["≠", limits.nonzero ? 0 : null]].filter(([, value]) => value != null).map(([symbol, value]) => symbol + " " + value)
    .concat(limits.integer || limits.type === "integer" ? [tr("整数", "Integer")] : []).join(" · ");
  const dependencies = editing && dependenciesOf(model, editing.id);
  const upstream = dependencies?.upstream.filter(id => featureById(id));
  const downstream = dependencies?.downstream;
  const canGoBack = !!spec || tab === "parameters" && parameterPage !== "list";
  const backLabel = tr(`返回「${pageTitle}」`, `Back to ${pageTitle}`);
  React.useImperativeHandle(commandKeys, () => (event, action) => {
    if (busy || sketchMode) return;
    if (action === "undo" || action === "redo") {
      if (!locked) run({}, action === "undo" ? tr("撤销","Undo") : tr("重做","Redo"), action);
      return;
    }
    if (action) {
      navigate(action);
      if (action === "catalog") { setSearch(""); searchInput.current?.focus(); }
      return;
    }
    if (event.altKey) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (spec && operationsOpen) setOperationsOpen(false);
      else if (spec && advanced) setAdvanced(false);
      else if (canGoBack) navigate(tab);
      else onClose();
      return;
    }
    if (locked || !event.ctrlKey && !event.metaKey) return;
    const key = event.key.toLowerCase();
    if (key !== "z" && key !== "y") return;
    event.preventDefault();
    if (event.repeat) return;
    if (key === "y" || event.shiftKey) {
      if (project.canRedo) run({}, tr("重做", "Redo"), "redo");
    } else if (project.canUndo) run({}, tr("撤销", "Undo"), "undo");
  });
  const repairControls = <>
    {details?.external && <div className="mc-panel-scroll mc-preview-results">
      <ExternalChanges sources={details.external} tr={tr} />
    </div>}
    {details?.issue && <FeatureRepair key={JSON.stringify(details.operations)} issue={details.issue} model={model} tr={tr} locked={locked}
      onPreview={details.operations && (operations => run({ operations: [...details.operations, ...operations], commit: false },
        tr("修复特征", "Repair feature") + " · " + details.issue.name, "execute", "repair"))} />}
    {pending && <div className="mc-command-actions">
      <Button size="sm" variant="ghost" disabled={locked} onClick={() => {
        reset();
        setDetails(pending.details);
        setError(pending.error);
      }}>{tr("取消", "Cancel")}</Button>
      <Button size="sm" variant="primary" disabled={locked || !preview || preview.validation?.passed === false}
        onClick={() => run({ operations: pending.operations }, pending.summary)}>
        {pending.kind === "repair" ? tr("应用修复","Apply repair") : tr("应用修改", "Apply changes")}</Button>
    </div>}
  </>;
  if (sketchMode) return <SketchEditor key={editing?.id ?? "new"} project={project} target={target} request={request}
    feature={editing} command={spec?.id} component={editing?.component ?? view.component ?? "root"} initial={initial}
    locked={locked || !!pending} error={error} clearError={() => { setError(""); setDetails(null); }} run={run} close={onClose}
    repairControls={<>{repairControls}{pending && <PreviewReview preview={preview} tr={tr} language={language} />}</>}
    tr={tr} language={language} Picker={Picker} />;
  return (
  <section className="mc-parameter-panel mc-command-panel mc-panel" aria-busy={busy}>
    <header className="mc-view-header">
      {canGoBack && <Tooltip portal label={backLabel}>
        <Button variant="ghost" size="sm" icon={<IconChevronLeftOutlineRegular size={16} />}
          disabled={busy} aria-label={backLabel} onClick={() => navigate(tab)} />
      </Tooltip>}
      <strong>{spec ? label(spec) : pageTitle}</strong>
      <span className="mc-parameter-version">{busy ? "…" : tab === "history" && !spec ? features.length : null}</span>
      <Button variant="ghost" size="sm" icon={<IconCloseOutlineRegular size={16} />} disabled={busy} aria-label={t("close")} onClick={onClose} />
    </header>
    {model?.rollback && <div className="mc-command-actions">
      <Button size="sm" variant="outline" className="mc-command-row" disabled={locked} onClick={() => navigate("catalog")}>
        <span title={featureById(model.rollback)?.name}>{tr("在此步后插入","Insert after")} · {featureById(model.rollback)?.name}</span>
      </Button>
      <Button size="sm" variant="ghost" disabled={locked} onClick={() => run({ operations: [{ op: "roll" }] }, tr("恢复后续步骤","Resume steps"))}>{tr("恢复后续步骤","Resume steps")}</Button>
    </div>}
    {!spec && tab === "catalog" && <fieldset className="mc-command-filters" disabled={locked}>
      <Input ref={searchInput} autoFocus onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); if (search) setSearch(""); else onClose(); } }} placeholder={tr("搜索命令", "Search commands")} value={search} onChange={e => setSearch(e.target.value)} />
      {!search.trim() && <Picker value={group} items={Object.entries(groups).map(([id, zh]) => ({ id, label: tr(zh, id === "sheetmetal" ? "Sheet metal" : title(id)) }))}
        onChange={setGroup} />}
    </fieldset>}
    <div className="mc-panel-scroll" key={spec?.id || (tab === "catalog" ? group + search : tab)}>
      <fieldset disabled={locked || !!pending}>
        {spec ? <>
          {write && <div className="mc-command-actions"><Button variant="ghost" size="sm" aria-pressed={workspace.snapping}
            onClick={() => workspace.setSnapping(!workspace.snapping)}>{tr("捕捉","Snap")}</Button></div>}
          {(write || spec.output === "selection") && <Input value={name} aria-label={tr("名称", "Name")} onChange={e => setName(e.target.value)} />}
          {write && components.length > 1 && <Picker value={component} items={components.map(c => ({ id: c.id, label: c.name }))} onChange={setComponent} />}
          {!!(upstream?.length || downstream?.length || editing?.dependencies.parameters.length) &&
            <DisclosureRow expandable expandOnRowClick open={advanced} onToggle={() => setAdvanced(!advanced)}
              title={tr("特征依赖", "Dependencies") + " · " + upstream.length + " / " + downstream.length}>
              {[ [tr("上游特征", "Upstream"), upstream], [tr("受影响的特征", "Affected features"), downstream] ].map(([label, ids]) =>
                !!ids.length && <div className="mc-command-actions" key={label}><small>{label}</small>
                  {ids.map(id => <Button size="sm" variant="ghost" key={id} onClick={() => openFeature(featureById(id))}>
                    {featureById(id).name}{editing.blockedBy.includes(id) && tr(" · 阻塞", " · Blocking")}</Button>)}
                </div>)}
              {!!editing.dependencies.parameters.length && <small>{tr("关联参数", "Parameters")} · {editing.dependencies.parameters.join(", ")}</small>}
            </DisclosureRow>}
          {drill && drill.menus.map(menu => <div key={menu.label} className="mc-command-field">
            <span>{menu.label}</span><Picker value={menu.value} items={menu.items} onChange={id => {
              if (id === menu.value) return;
              setDimension("diameter");
              modify(menu.patch(id));
            }} />
          </div>)}
          {visibleFields.filter(f => f.type !== "mates" || draft.mates?.length).map(field => <div key={field.key} className="mc-command-field" data-invalid={plan.issues?.some(issue => issue.key === field.key) || undefined}
            onFocus={() => { if (field.type === "number") setDimension(field.key); }}>
            <span>{tr(fields[field.key], title(field.key))}{field.unit === "mm" ? " (mm)" : field.unit === "deg" ? " (°)" : ""}{field.required ? " *" : ""}
              {editing?.overrides?.some(d => !d.instance && d.field === field.key) && tr(" · 原始值", " · Original")}
            </span>
            <Field field={field} value={draft[field.key]} context={context}
              change={value => modify({ [field.key]: drill && field.key === "face" ? value ?? "" : value,
                ...(field.type === "file" && { expressions: undefined, reload: false, writeBack: false }) })} />
          </div>)}
          {editing?.external && <ExternalFields key={editing.id} feature={editing} draft={draft} modify={modify}
            review={project.design.review} tr={tr} />}
          {!!editing?.overrides?.length && <div className="mc-command-stack">
            <strong>{tr("独立尺寸", "Overrides")}</strong>
            {editing.overrides.map(d => {
              const items = editing.instances ?? editing.outputs ?? [];
              const index = items.findIndex(m => m.uid === d.instance);
              const target = !d.instance ? tr("特征", "Feature") : index < 0 ? d.instance : tr("实例 ", "Instance ") + (index + 1);
              return <div key={JSON.stringify([d.field, d.instance])} className="mc-canvas-line">
                <span>{target} · {tr(fields[d.field] ?? d.field, title(d.field))} · {display(d.value)}</span>
                <Button size="sm" variant="ghost" disabled={locked} onClick={() => run({ operations: [
                  { ...d, op: "set_dimension", id: editing.id, value: null }] }, tr("恢复继承", "Restore inheritance") + " · " + editing.name)}>
                  {tr("恢复继承", "Inherit")}</Button>
              </div>;
            })}
          </div>}
          <div className="mc-command-actions">
            {write && <Button size="sm" variant="ghost" aria-pressed={live} onClick={() => { setPaused(false); setLive(!live); onPreview(null); }}>{tr("实时预览", "Live preview")}</Button>}
            {write && <Button size="sm" variant="outline" disabled={!plan.valid} onClick={() => submit(false)}>{tr("预览", "Preview")}</Button>}
            {spec.output === "selection" && !editing && <Button size="sm" variant="outline" disabled={!plan.valid} onClick={() => submit(true, true)}>{tr("保存选择", "Save selection")}</Button>}
            <Button size="sm" variant="primary" disabled={!plan.valid} onClick={() => submit(true)}>{write ? tr("应用", "Apply") :
              spec.mode === "query" ? tr("查询", "Query") : tr("生成", "Generate")}</Button>
          </div>
          {plan.invalid && <div role="alert">{tr("参数格式错误", "Invalid input")} {plan.invalid}</div>}
          {!!plan.issues?.length && <div role="alert">{plan.issues.map(issue => issueLabel(issue, tr)).join(" · ")}</div>}
          {editing && <DisclosureRow expandable expandOnRowClick title={tr("特征操作","Feature actions")} open={operationsOpen}
            onToggle={() => setOperationsOpen(!operationsOpen)}><div className="mc-command-actions">
            {spec.output !== "selection" && change("activate", tr("设为输出", "Set output"))}
            {activeIndex > 0 && <Button size="sm" variant="outline" disabled={locked}
              onClick={() => run({ operations: [{ op: "roll", id: features[activeIndex-1].id }] }, tr("回滚到此之前","Roll back before") + " · " + editing.name)}>
              {tr("回滚到此之前","Roll back before")}</Button>}
            {change("suppress", editing.suppressed ? tr("解除抑制", "Resume") : tr("抑制", "Suppress"), { suppressed: !editing.suppressed })}
            {!!Object.keys(editing.bindings).length && change("rebind", tr("重新绑定", "Rebind"))}
            {activeIndex > 0 && change("move", tr("上移", "Move up"), { before: features[activeIndex - 1].id })}
            {activeIndex < features.length - 1 && change("move", tr("下移", "Move down"), { before: features[activeIndex + 2]?.id })}
            {change("remove_feature", tr("删除", "Delete"))}
          </div></DisclosureRow>}
          {result?.data && <>
            {spec.output === "png" && <img alt={label(spec)} src={"data:image/png;base64," + result.data} />}
            <Button variant="outline" size="sm" onClick={() => download(result)}>{tr("下载", "Download")} · {result.bytes} B</Button>
          </>}
          {result && !result.data && <pre>{JSON.stringify(result.value, null, 2)}</pre>}
        </> : tab === "assembly" ? <AssemblyPanel key={project.head} model={model} view={view} update={update} tr={tr}
          motion={range => request("motion", { ...target, ...range })}
          run={run} openFeature={openFeature} create={id => choose(commandById(id))} />
        : tab === "history" ? <>
          <div className="mc-command-actions">
            <Button variant="outline" size="sm" onClick={() => run({ operations: [{ op: "rebuild" }] }, tr("重建", "Rebuild"))}>{tr("重建", "Rebuild")}</Button>
            <Button variant="ghost" size="sm" aria-pressed={componentsOpen} onClick={() => setComponentsOpen(!componentsOpen)}>
              {tr("特征与组件", "Features and components")}</Button>
          </div>
          {componentsOpen ? <DesignTree components={components} features={features} view={view} openFeature={openFeature}
            commandName={id => commandById(id) ? label(commandById(id)) : id} update={update} run={run} tr={tr} locked={locked} /> :
            <Timeline model={model} selected={selectedStep} setSelected={setSelectedStep} openFeature={openFeature} run={run} locked={locked} tr={tr} />}
        </> : tab === "inspections" ? <Inspections key={project.modelFile + ":" + project.head} project={project} tr={tr}
          run={run} Picker={Picker} language={language} request={request} />
        : tab === "delivery" ? <Delivery key={project.modelFile + ":" + project.head} project={project} tr={tr}
          request={request} run={run} locked={locked} download={download} Picker={Picker} language={language} />
        : tab === "properties" ? <>
            {activeObject && <ObjectMetadata key={project.head + ":" + activeObject.id} model={model} object={activeObject}
              run={run} tr={tr} openFeature={openFeature} locked={locked} language={language}
              controls={controls} adjustDimensions={adjustDimensions} openParameter={openParameter} />}
            <ObjectProperties view={view} scene={scene} design={project.design} features={features} openFeature={openFeature} update={update} tr={tr} />
        </> : tab === "catalog" ?
          <div className="mc-command-list">
            {!search.trim() && filtered.some(item => !states.get(item.id).available) &&
              <Button variant="ghost" size="sm" aria-pressed={showMissing} onClick={() => setShowMissing(!showMissing)}>
                {showMissing ? tr("仅可用命令","Available commands") : tr("显示全部命令","Show all commands")}
              </Button>}
            {filtered.filter(item => search.trim() || showMissing || states.get(item.id).available).map(item => {
              const state = states.get(item.id);
              return <Button key={item.id} variant="ghost" size="sm" disabled={!state.available} onClick={() => choose(item)}>
                {label(item)}
                {state.available && !!state.score && <small>{tr("预填","Prefill")} · {Object.keys(state.inputs).filter(key =>
                  item.fields.some(f => f.key === key && geometry(f.type))).map(key => tr(fields[key], title(key))).join(", ")}</small>}
                {!state.available && <small>{tr("缺少", "Missing ")}{state.missing.map(key => tr(fields[key], title(key))).join(", ")}</small>}
              </Button>;
            })}
          </div>
        : parameterPage === "list" ? <>
          <div className="mc-command-actions">
            {!!controls.length && <Button size="sm" variant="primary" onClick={() => adjustDimensions()}>{tr("调整尺寸","Adjust dimensions")}</Button>}
            <Button size="sm" variant="outline" onClick={() => openParameter(null)}>{tr("新建参数","New parameter")}</Button>
          </div>
          {!!parameters.length && <Input placeholder={tr("搜索参数或公式","Search parameters or expressions")}
            value={parameterSearch} onChange={e => setParameterSearch(e.target.value)} />}
          {matching.filter(p => Number.isFinite(p.definition)).map(parameterRow)}
          {!!derived.length && <DisclosureRow expandable expandOnRowClick open={derivedOpen || !!searchTerm}
            title={tr("派生参数","Derived parameters") + " · " + derived.length} onToggle={() => setDerivedOpen(!derivedOpen)}>
            <div className="mc-command-stack">{derived.map(parameterRow)}</div>
          </DisclosureRow>}
        </> : <>
          {selectedParameter ? <>
            <div className="mc-canvas-pair"><strong>{parameter}</strong><span>{selectedParameter.value} {control?.unit ?? selectedParameter.unit}</span></div>
            {limitText && <span>{limitText}</span>}
            {control && <Button size="sm" variant="primary" onClick={() => adjustDimensions(control.id)}>
              {tr("调整尺寸","Adjust dimensions")} · {control.label[language]}</Button>}
            {view.objects.filter(o => o.ref === model?.output && o.parameterIds.includes(parameter)).map(o =>
              <Button key={o.id} size="sm" variant="ghost" onClick={() => {
                update({ focused: o.id, isolate: null, visibility: { [o.id]: true }, editing: null });
                setTab("properties");
              }}>{o.name}</Button>)}
          </> : <Input placeholder={tr("参数名", "Parameter")} value={parameter} onChange={e => { reset(); setParameter(e.target.value); }} />}
          <DisclosureRow expandable expandOnRowClick open={advanced} onToggle={() => setAdvanced(!advanced)}
            title={control ? tr("改用公式","Use expression") : tr("参数定义","Parameter definition")}>
            <div className="mc-command-stack">
              <Input placeholder={control ? tr("公式","Expression") : tr("数值或公式", "Value or expression")}
                value={expression} aria-invalid={invalidValue || undefined} onChange={e => { reset(); setExpression(e.target.value); }} />
              <div className="mc-command-actions">
                <Button size="sm" variant="outline" disabled={!canSet || !project.head} onClick={() => setValue(false)}>{tr("预览", "Preview")}</Button>
                <Button size="sm" variant="primary" disabled={!canSet} onClick={() => setValue(true)}>{tr("应用", "Apply")}</Button>
              </div>
            </div>
          </DisclosureRow>
          {selectedParameter && model && <ParameterTools key={project.head + ":" + selectedParameter.id} parameter={selectedParameter}
            basis={String(model.properties?.[selectedParameter.uid]?.basis ?? "")} request={request} run={run} target={target} tr={tr} language={language} />}
          {selectedParameter && <Button size="sm" variant="ghost" onClick={() => {
            if (project.head) run({ operations: [{ op: "remove_parameter", id: parameter }] }, tr("删除参数","Delete parameter") + " · " + parameter);
            else { setInitial(initial.filter(p => p.id !== parameter)); setParameterPage("list"); }
          }}>{tr("删除参数", "Delete parameter")}</Button>}
        </>}
      </fieldset>
    </div>
    <PreviewReview preview={preview} tr={tr} language={language} />
    {error && <div role="alert">{error}</div>}
    {repairControls}
    {details?.featureId && featureById(details.featureId) && <Button size="sm" variant="outline"
      onClick={() => openFeature(featureById(details.featureId))}>{tr("编辑特征","Edit feature")} · {featureById(details.featureId).name}</Button>}
  </section>
  );
}
