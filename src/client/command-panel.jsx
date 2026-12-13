import React, { useEffect, useRef, useState } from "react";
import { Button, Input, Menu, Switch, SegmentedControl, IconCloseOutlineRegular, IconChevronDownOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import { downloadBlob } from "./download.js";

const catalogs = new WeakMap();
const fields = {
  length: "长度", width: "宽度", height: "高度", radius: "半径", bottomRadius: "底面半径", topRadius: "顶面半径", majorRadius: "主半径", minorRadius: "截面半径", topLength: "顶面长度",
  angle: "角度", innerRadius: "内半径", outerRadius: "外半径", body: "对象", tool: "工具体", bodies: "对象组", profile: "轮廓", both: "双向", taper: "拔模角", axis: "轴", outline: "外轮廓",
  sections: "截面组", ruled: "直纹", path: "路径", twist: "扭转角", translational: "平移扫掠", edges: "边", start: "起点", end: "终点",
  law: "半径分布", setback: "退让距离", distance: "距离", length2: "第二距离", reference: "参考面", thickness: "厚度", openings: "开口面",
  walls: "壁面", wallThickness: "壁厚", faces: "面", plane: "平面", sheet: "曲面", curves: "曲线组", direction: "方向", by: "位移",
  depth: "深度", boreRadius: "沉孔半径", boreDepth: "沉孔深度", sinkRadius: "锥孔半径", points: "点列", xSpacing: "X间距", ySpacing: "Y间距", xCount: "X数量", yCount: "Y数量", count: "数量",
  spacing: "间距", factor: "比例", origin: "原点", ends: "终点列", rx: "X半径", ry: "Y半径", sides: "边数", fillet: "圆角", text: "文字", size: "字高", profiles: "轮廓组", outer: "外环", holes: "内环", face: "面",
  closed: "闭合", center: "中心", startAngle: "起始角", through: "经过点", sagitta: "矢高", tangent: "切向", endAngle: "终止角", tangents: "切向组", pitch: "螺距", endRadius: "末端半径",
  edge: "边", tolerance: "公差", point: "点", endTangent: "末端切向", wire: "线框", other: "另一条边", grid: "点阵", first: "第一对象", second: "第二对象", u: "U向曲线", v: "V向曲线",
  keep: "保留点", rails: "导轨组", rail: "导轨", sheets: "曲面组", line: "折弯线", kFactor: "K因子", lengths: "长度组", index: "索引", sources: "来源组", source: "来源",
  color: "颜色", density: "密度", step: "步长", label: "标记", stripes: "条纹数", file: "文件", fraction: "保留比例",
};
const groups = { part: "零件", sketch: "草图", curve: "曲线", surface: "曲面", sheetmetal: "钣金", deform: "变形",
  select: "选择", measure: "测量", mold: "模具", picture: "图像", files: "文件" };
const title = key => key.replace(/([A-Z])/g, " $1").replace(/^./, s => s.toUpperCase());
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

function Picker({ value, label, items, onChange }) {
  const [open, setOpen] = useState(false);
  return <Menu portal dense autoFocus minWidthFromAnchor className="mc-inspection-model-menu" open={open}
    onClose={() => setOpen(false)} items={items} selectedIds={value ? [value] : []}
    anchor={<Button type="button" variant="outline" className="mc-inspection-model-picker" size="sm" aria-expanded={open}
      disabled={!items.length} onClick={() => setOpen(!open)}>
      <span>{items.find(item => item.id === value)?.label || label}</span><IconChevronDownOutlineRegular size={14} />
    </Button>}
    onSelect={id => { setOpen(false); onChange(id); }} />;
}

function geometryOptions(objects, type, acceptsMesh) {
  const options = [];
  const multiple = type.endsWith("s");
  for (const { id, name, output } of objects) {
    const add = (label, value) => options.push({ label, id: JSON.stringify(value) });
    const match = kind => acceptsMesh && kind === "Mesh" || type.startsWith("shape") && kind !== "Mesh" || type.startsWith(kind.toLowerCase()) ||
      type.startsWith("curve") && ["Edge", "Wire"].includes(kind) || type.startsWith("surface") && ["Face", "Shell"].includes(kind);
    const label = name + " · " + id;
    if (!Array.isArray(output)) {
      if (output && match(output)) add(label, "@" + id);
      continue;
    }
    if (multiple && output.every(match)) add(label, "@" + id);
    output.forEach((kind, item) => { if (match(kind)) add(label + " [" + item + "]", { ref: id, item }); });
  }
  return options;
}

function ReferenceInput({ type, acceptsMesh, value, change, objects, picks, output, tr }) {
  const items = geometryOptions(objects, type, acceptsMesh);
  const values = value ? [value].flat() : [];
  const multi = type.endsWith("s");
  const selected = picks.filter(pick => type.startsWith(pick.kind.slice(0, -1)) || type.startsWith("shape") ||
    pick.kind === "edges" && type.startsWith("curve") || pick.kind === "faces" && type.startsWith("surface"));
  function append(refs) {
    change(multi ? [...values, ...refs] : refs[0]);
  }
  return <div className="mc-command-stack">
    {values.map((ref, i) => <Button key={i} type="button" variant="ghost" size="sm"
      onClick={() => change(multi && values.length > 1 ? values.filter((_, index) => index !== i) : undefined)}>
      <span>{items.find(item => item.id === JSON.stringify(ref))?.label ||
        [ref.ref, ref.kind, ref.index, ref.selector && JSON.stringify(ref.selector)].filter(v => v != null).join(" · ")}</span> ×
    </Button>)}
    <Picker label={tr("选择对象", "Select object")} items={items} onChange={id => append([JSON.parse(id)])} />
    {!!selected.length && <Button type="button" variant="outline" size="sm"
      onClick={() => append(selected.map(({ kind, index, item }) => ({ ref: output, kind, index, ...(item == null ? {} : { item }) })))}>
      {tr("引用所选", "Use selection")} · {selected.length}
    </Button>}
  </div>;
}

function Field({ field, value, change, context }) {
  const { tr, parameters, files } = context;
  const { key, type } = field;
  const label = tr(fields[key], title(key));
  if (type === "bool") return <Switch label={label} checked={!!value} onChange={change} />;
  if (geometry(type)) return <ReferenceInput {...context} type={type} acceptsMesh={field.acceptsMesh} value={value} change={change} />;
  if (type === "axis" || type === "plane") {
    const options = type === "axis" ? ["X", "Y", "Z"] : ["XY", "XZ", "YZ", "YX", "ZX", "ZY"];
    const custom = typeof value === "object";
    const keys = type === "axis" ? ["origin", "direction"] : ["origin", "normal", "xDir"];
    return <div className="mc-command-stack">
      <Picker value={custom ? "custom" : value} label={label}
        items={[...options.map(id => ({ id, label: id })), { id: "custom", label: tr("自定义", "Custom") }]}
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
    {depth[type] === 0 && !!parameters.length && <Picker label={tr("绑定参数", "Bind parameter")}
      items={parameters.map(p => ({ id: p.id, label: p.id + " · " + p.value }))} onChange={id => change("=" + id)} />}
    {type === "file" && !!files.length && <Picker label={tr("设计文件", "Design file")}
      items={files.map(f => ({ id: f.path, label: f.path }))} onChange={change} />}
  </div>;
}

function convert(field, value, editing) {
  if (value == null || value === "") return undefined;
  if (Object.hasOwn(depth, field.type)) return editing ? format(value, depth[field.type]) : parse(value, depth[field.type]);
  if (["axis", "plane"].includes(field.type) && typeof value === "object")
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== "").map(([k, v]) => [k, editing ? format(v, 1) : parse(v, 1)]));
  return value;
}

function convertFields(spec, values, editing) {
  return Object.fromEntries(spec.fields.map(field => [field.key, convert(field, values[field.key], editing)]).filter(([, v]) => v !== undefined));
}

export function CommandPanel({ project, language, request, disabled, onApplied, onOperation, onClose, onPreview, picks, t }) {
  const tr = (zh, en) => language === "zh" ? zh : en;
  const [commands, setCommands] = useState(() => catalogs.get(request) ?? []);
  const active = useRef(false);
  const [tab, setTab] = useState("features"), [group, setGroup] = useState("part"), [search, setSearch] = useState("");
  const [spec, setSpec] = useState(null), [editing, setEditing] = useState(null);
  const [name, setName] = useState(""), [draft, setDraft] = useState({});
  const [parameter, setParameter] = useState(""), [expression, setExpression] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [result, setResult] = useState(null);
  const model = project.design?.featureModel;
  const [initial, setInitial] = useState([]);
  const features = model?.features ?? [], parameters = model?.parameters ?? initial;
  const output = model?.output ?? "base";
  const options = [
    { value: "features", label: tr("特征", "Features") },
    { value: "catalog", label: tr("命令", "Commands") },
    { value: "parameters", label: tr("参数", "Parameters") },
  ];
  const label = item => tr(item.label.zh, item.label.en);
  const locked = disabled || busy;
  const activeIndex = features.findIndex(item => item.id === editing?.id);
  const available = activeIndex < 0 ? features : features.slice(0, activeIndex);
  const objects = model?.baseRevision || (!model && project.head)
    ? [{ id: "base", name: tr("基础模型", "Base"), output: "Part" }, ...available] : available;
  const context = { tr, objects, picks, output, parameters, files: project.referenceFiles ?? [] };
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
    setResult(null);
    setError("");
    onPreview(null);
  }
  function navigate(value) {
    reset();
    setSpec(null);
    setEditing(null);
    setTab(value);
  }
  function choose(item, feature) {
    if (!item) return;
    reset();
    setEditing(feature);
    setSpec(item);
    setName(feature?.name ?? label(item));
    setDraft(feature ? convertFields(item, feature.inputs, true) : {});
  }
  async function run(payload, summary) {
    if (locked) return;
    reset();
    const applying = !!payload.operations && payload.commit !== false;
    setBusy(true);
    if (applying) onOperation({ phase: "working" });
    try {
      const response = await request("execute", { projectId: project.id, modelFile: project.modelFile,
        expectedRevision: project.head, ...payload, summary });
      if (response.results) {
        const [item] = response.results;
        setResult(item);
        if (item.data && spec.output !== "png") download(item);
      } else if (response.committed) {
        if (active.current) onOperation({ phase: "done", revision: response.head });
        await onApplied(project);
      } else if (active.current) onPreview(response);
    } catch (failure) {
      const message = failure.localized?.[language] || failure.message;
      setError(message);
      if (active.current && applying) onOperation({ phase: "error", error: message });
    } finally { setBusy(false); }
  }
  function download(item) {
    const data = Uint8Array.from(atob(item.data), c => c.charCodeAt(0));
    downloadBlob(new Blob([data]), item.name);
  }
  function submit(commit, saveSelection = false) {
    try {
      const inputs = convertFields(spec, draft, false);
      const call = { command: spec.id, inputs };
      if (spec.mode !== "feature" && !saveSelection && !editing) return run({ requests: [call] }, label(spec));
      let n = features.length + 1;
      while (features.some(item => item.id === "f" + n)) n++;
      const feature = { op: "upsert", id: editing?.id ?? "f" + n, name: name.trim() || label(spec), ...call };
      const parameters = initial.map(({ id, definition }) => ({ op: "set_parameter", id, value: definition }));
      return run({ operations: [...parameters, feature], commit }, feature.name);
    } catch (failure) { setError(tr("参数格式错误", "Invalid input") + " " + failure.message); }
  }
  function change(op, text, extra) {
    return <Button type="button" size="sm" variant="ghost" disabled={locked}
      onClick={() => run({ operations: [{ op, id: editing.id, ...extra }] }, text + " · " + editing.name)}>{text}</Button>;
  }
  function setValue(commit) {
    const value = Number.isFinite(Number(expression)) ? Number(expression) : { expression };
    if (!project.head) {
      setInitial([...initial.filter(p => p.id !== parameter.trim()), { id: parameter.trim(), definition: value, value: value.expression ?? value }]);
      setExpression("");
      setParameter("");
      return;
    }
    run({ operations: [{ op: "set_parameter", id: parameter.trim(), value }], commit }, parameter + " = " + expression);
  }
  const filtered = commands.filter(item => search.trim()
    ? [item.id, item.label.zh, item.label.en].some(text => text.toLowerCase().includes(search.trim().toLowerCase()))
    : item.id.startsWith(group + "."));
  const write = spec?.mode === "feature" || editing;
  const canSet = parameter.trim() && expression.trim();
  return <section className="mc-parameter-panel mc-command-panel mc-panel" aria-busy={busy}>
    <header className="mc-view-header">
      <strong>{spec ? label(spec) : tr("CAD 命令", "CAD commands")}</strong>
      <span className="mc-parameter-version">{busy ? "…" : "v" + project.head}</span>
      <Button variant="ghost" size="sm" icon={<IconCloseOutlineRegular size={16} />} disabled={busy} aria-label={t("close")} onClick={onClose} />
    </header>
    {spec ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => navigate(tab)}>
      ‹ {options.find(item => item.value === tab).label}
    </Button> : <SegmentedControl id="mc-command-tabs" label={tr("设计", "Design")} options={options} value={tab} onChange={navigate} disabled={busy} />}
    {!spec && tab === "catalog" && <fieldset className="mc-command-filters" disabled={locked}>
      <Input placeholder={tr("搜索命令", "Search commands")} value={search} onChange={e => setSearch(e.target.value)} />
      {!search.trim() && <Picker value={group} items={Object.entries(groups).map(([id, zh]) => ({ id, label: tr(zh, id === "sheetmetal" ? "Sheet metal" : title(id)) }))}
        onChange={setGroup} />}
    </fieldset>}
    <div className="mc-panel-scroll" id={"mc-command-tabs-" + tab + "-panel"} key={spec?.id || (tab === "catalog" ? group + search : tab)}>
      <fieldset disabled={locked}>
        {spec ? <>
          {(write || spec.output === "selection") && <Input value={name} aria-label={tr("名称", "Name")} onChange={e => setName(e.target.value)} />}
          {spec.fields.map(field => <div key={field.key} className="mc-command-field">
            <span>{tr(fields[field.key], title(field.key))}{field.unit === "mm" ? " (mm)" : field.unit === "deg" ? " (°)" : ""}{field.required ? " *" : ""}</span>
            <Field field={field} value={draft[field.key]} context={context}
              change={value => { reset(); setDraft({ ...draft, [field.key]: value }); }} />
          </div>)}
          <div className="mc-command-actions">
            {write && <Button size="sm" variant="outline" onClick={() => submit(false)}>{tr("预览", "Preview")}</Button>}
            {spec.output === "selection" && !editing && <Button size="sm" variant="outline" onClick={() => submit(true, true)}>{tr("保存选择", "Save selection")}</Button>}
            <Button size="sm" variant="primary" onClick={() => submit(true)}>{write ? tr("应用", "Apply") :
              spec.mode === "query" ? tr("查询", "Query") : tr("生成", "Generate")}</Button>
          </div>
          {editing && <div className="mc-command-actions">
            {spec.output !== "selection" && change("activate", tr("设为输出", "Set output"))}
            {change("suppress", editing.suppressed ? tr("解除抑制", "Resume") : tr("抑制", "Suppress"), { suppressed: !editing.suppressed })}
            {!!Object.keys(editing.bindings).length && change("rebind", tr("重新绑定", "Rebind"))}
            {activeIndex > 0 && change("move", tr("上移", "Move up"), { before: features[activeIndex - 1].id })}
            {activeIndex < features.length - 1 && change("move", tr("下移", "Move down"), { before: features[activeIndex + 2]?.id })}
            {change("remove_feature", tr("删除", "Delete"))}
          </div>}
          {result?.data && <>
            {spec.output === "png" && <img alt={label(spec)} src={"data:image/png;base64," + result.data} />}
            <Button variant="outline" size="sm" onClick={() => download(result)}>{tr("下载", "Download")} · {result.bytes} B</Button>
          </>}
          {result && !result.data && <pre>{JSON.stringify(result.value, null, 2)}</pre>}
        </> : tab === "features" ? <>
          <div className="mc-command-actions">
            <Button variant="primary" size="sm" onClick={() => navigate("catalog")}>{tr("添加命令", "Add command")}</Button>
            {!!features.length && <Button variant="outline" size="sm" onClick={() => run({ operations: [{ op: "rebuild" }] }, tr("重建", "Rebuild"))}>{tr("重建", "Rebuild")}</Button>}
          </div>
          {features.map(item => <Button className="mc-command-row" key={item.id} variant="ghost" size="sm"
            aria-pressed={item.id === output} onClick={() => choose(commands.find(command => command.id === item.command), item)}>
            <span>{item.name} · {item.id}{item.suppressed ? tr(" · 已抑制", " · Suppressed") : item.blockedBy.length ? tr(" · 已阻塞", " · Blocked") : ""}</span>
            <small>{[...item.dependencies.features, ...item.dependencies.parameters].join(", ")}</small>
          </Button>)}
        </> : tab === "catalog" ?
          <div className="mc-command-list">
            {filtered.map(item => <Button key={item.id} variant="ghost" size="sm" onClick={() => choose(item)}>{label(item)}</Button>)}
          </div>
        : <>
          <Input placeholder={tr("参数名", "Parameter")} value={parameter} onChange={e => { reset(); setParameter(e.target.value); }} />
          <Input placeholder={tr("数值或公式", "Value or expression")} value={expression} onChange={e => { reset(); setExpression(e.target.value); }} />
          <div className="mc-command-actions">
            <Button size="sm" variant="outline" disabled={!canSet || !project.head} onClick={() => setValue(false)}>{tr("预览", "Preview")}</Button>
            <Button size="sm" variant="primary" disabled={!canSet} onClick={() => setValue(true)}>{tr("应用", "Apply")}</Button>
            {parameters.some(p => p.id === parameter) && <Button size="sm" variant="ghost"
              onClick={() => !project.head ? setInitial(initial.filter(p => p.id !== parameter)) : run({ operations: [{ op: "remove_parameter", id: parameter }] }, tr("删除参数", "Delete parameter") + " · " + parameter)}>{tr("删除", "Delete")}</Button>}
          </div>
          {parameters.map(p => <Button key={p.id} variant="ghost" size="sm"
            onClick={() => { reset(); setParameter(p.id); setExpression(String(p.definition.expression ?? p.definition)); }}>
            {p.id} = {p.value}
          </Button>)}
        </>}
      </fieldset>
    </div>
    {error && <div role="alert">{error}</div>}
  </section>;
}
