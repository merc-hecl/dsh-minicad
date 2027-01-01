import React, { useState } from "react";
import { Button, DisclosureRow, Input, Switch } from "@deepseek-ai/dsh-client-ui-primitives";
import { Picker } from "./command-fields.jsx";

const labels = {
  fixed: ["固定", "Fixed"], flush: ["贴合", "Flush"], coaxial: ["同轴", "Coaxial"],
  align: ["对齐", "Align"], offset: ["偏距", "Offset"], angle: ["角度", "Angle"],
  revolute: ["转动", "Revolute"], slider: ["滑动", "Slider"],
};
export const mateLabel = (kind, tr) => tr(...labels[kind]);
const driven = kind => kind === "revolute" || kind === "slider";
const unit = kind => kind === "revolute" || kind === "angle" ? "°" : "mm";
const fmt = n => Number(n.toFixed(4));
const display = n => n?.parameter ? "=" + n.parameter : String(n ?? "");
const numeric = s => s.trim() && Number.isFinite(Number(s));
const scalar = s => s.startsWith("=") && s.length > 1 ? { parameter: s.slice(1) } : numeric(s) ? Number(s) : null;
const vector = s => s.split(",").map(x => scalar(x.trim()));
const axes = vectors => vectors.map(a => a.map(fmt).join(", ")).join(" · ");

export function Mobility({ item, tr }) {
  if (!item) return null;
  return <div className="mc-command-stack">
    <div className="mc-canvas-pair"><span>{tr("剩余自由度", "Remaining DOF")}</span><strong>{item.dof}</strong></div>
    {!!item.translations.length && <small>{tr("平移", "Translation")} · {axes(item.translations)}</small>}
    {!!item.rotations.length && <small>{tr("旋转", "Rotation")} · {axes(item.rotations)}</small>}
  </div>;
}

function TextField({ label, value, change }) {
  return <label className="mc-command-field">
    <span>{label}</span><Input aria-label={label} value={value} onChange={e => change(e.target.value)} />
  </label>;
}

function Travel({ mate, owner, motion, preview, tr, assembly }) {
  const [range, setRange] = useState({
    from: display(mate.limits?.min ?? mate.value), to: display(mate.limits?.max ?? mate.value), intervals: "24",
  });
  const [state, setState] = useState({});
  const { busy, error, result, index } = state;
  const fields = { from: tr("起点", "Start"), to: tr("终点", "End"), intervals: tr("分段数", "Intervals") };
  const valid = Object.values(range).every(numeric) && Number.isInteger(+range.intervals) &&
    +range.intervals > 0 && +range.intervals <= 360 && +range.from !== +range.to;
  async function check() {
    setState({ busy: true });
    try {
      const result = await motion({ owner, mateId: mate.id, from: +range.from, to: +range.to, intervals: +range.intervals });
      const focus = result.firstConflict ?? result.minimum;
      setState({ result, index: result.samples.findIndex(s => s.value === focus.value) });
    } catch (e) {
      setState({ error: e.localized ? tr(e.localized.zh, e.localized.en) : e.message });
    }
  }
  const name = id => assembly.instances.find(i => i.partId === id)?.path.join(" / ");
  const sample = result?.samples[index];
  const position = item => fmt(item.value) + " " + unit(mate.kind);
  const show = () => preview([{ op: "set_pose", id: owner, mateId: mate.id, value: sample.value }],
    tr("调整关节", "Change joint position") + " · " + mate.id + " · " + position(sample));
  return <div className="mc-command-stack">
    <strong>{tr("运动检查", "Motion check")} · {unit(mate.kind)}</strong>
    <fieldset disabled={busy} className="mc-motion-range">
      {Object.entries(fields).map(([key, label]) => <TextField key={key} label={label} value={range[key]}
        change={s => { setRange({ ...range, [key]: s }); setState({}); }} />)}
    </fieldset>
    <Button size="sm" variant="outline" disabled={busy || !valid} onClick={check}>
      {busy ? tr("检查中…", "Checking…") : tr("检查行程", "Check travel")}
    </Button>
    {error && <small role="alert">{error}</small>}
    {result && <>
      <div className="mc-canvas-pair"><strong>{result.conflict ? tr("运动干涉", "Interference") :
        result.minimum.relation === "contact" ? tr("接触", "Contact") : tr("正间隙", "Separated")}</strong>
        <span>{tr("采样点", "Samples")} · {result.samples.length}</span></div>
      <div className="mc-canvas-pair"><span>{tr("最小间隙", "Minimum gap")}</span><span>{fmt(result.minimum.distance)} mm</span></div>
      {result.conflict && <>
        <div className="mc-canvas-pair"><span>{tr("首个干涉点", "First interference")}</span><span>{position(result.firstConflict)}</span></div>
        <div className="mc-canvas-pair"><span>{tr("最大干涉体积", "Peak interference")}</span>
          <span>{fmt(result.minimum.interferenceVolume)} mm³</span></div>
      </>}
      <input type="range" className="mc-view-slider" aria-label={tr("采样位置", "Sample position")} min={0}
        max={result.intervals} step={1} value={index} onChange={e => setState({ result, index: Number(e.target.value) })} />
      <small>{name(sample.from)} ↔ {name(sample.to)}</small>
      <div className="mc-canvas-pair"><span>{position(sample)}</span><span>{sample.relation === "interference"
        ? tr("干涉 ", "Interference ") + fmt(sample.interferenceVolume) + " mm³"
        : sample.relation === "contact" ? tr("接触", "Contact") : tr("间隙 ", "Gap ") + fmt(sample.distance) + " mm"}</span></div>
      <Button variant="outline" size="sm" onClick={show}>
        {tr("预览位置", "Preview pose")} · {position(sample)}
      </Button>
    </>}
  </div>;
}

function datumDraft(datum) {
  if (datum?.face != null) return datum;
  return { origin: (datum?.origin ?? [0, 0, 0]).map(display).join(", "), axis: (datum?.axis ?? [0, 0, 1]).map(display).join(", ") };
}

function readDatum(draft) {
  if (draft.face != null) return draft;
  const origin = vector(draft.origin), axis = vector(draft.axis);
  if (origin.length === 3 && axis.length === 3 && ![...origin, ...axis].includes(null)) return { origin, axis };
}

function Datum({ draft, change, picked, tr }) {
  return <div className="mc-command-stack">
    <div className="mc-command-actions">
      <Button size="sm" variant="outline" disabled={!picked} onClick={() => change(picked)}>
        {tr("使用选中面", "Use picked face")}{picked && " · " + (picked.face + 1)}
      </Button>
      {draft.face != null && <Button size="sm" variant="ghost" onClick={() => change(datumDraft())}>{tr("局部坐标", "Local frame")}</Button>}
    </div>
    {draft.face != null ? <small>{[...draft.path ?? [], tr("面", "Face") + " " + (draft.face + 1)].join(" / ")}</small> :
      <div className="mc-mate-datum">
        <TextField label={tr("原点", "Origin") + " · mm"} value={draft.origin} change={origin => change({ ...draft, origin })} />
        <TextField label={tr("方向", "Direction")} value={draft.axis} change={axis => change({ ...draft, axis })} />
      </div>}
  </div>;
}

function MateForm({ feature, previous, picks, tr, preview }) {
  const { members, mates = [] } = feature.inputs;
  const [kind, setKind] = useState(previous?.kind ?? (picks.length === 2 ? "flush" : "fixed"));
  const [parent, setParent] = useState(previous?.parent ?? (previous || picks.length !== 2 ? "" : picks[0].id));
  const [child, setChild] = useState(previous?.child ?? picks.at(-1)?.id ?? members[0].id);
  const [base, setBase] = useState(datumDraft(previous?.base ?? picks.find(p => p.id === parent)?.datum));
  const [follower, setFollower] = useState(datumDraft(previous?.follower ?? picks.find(p => p.id === child)?.datum));
  const [flip, setFlip] = useState(!!previous?.flip);
  const [value, setValue] = useState(display(previous?.value ?? 0));
  const [min, setMin] = useState(display(previous?.limits?.min));
  const [max, setMax] = useState(display(previous?.limits?.max));
  const options = members.map(m => ({ id: m.id, label: m.name ? m.name + " · " + m.id : m.id }));
  let n = 1;
  while (mates.some(m => m.id === "m" + n)) n++;
  const fixed = kind === "fixed", joint = driven(kind), geometric = !fixed && !joint;
  const adjustable = joint || ["offset", "angle"].includes(kind);
  const limited = joint && !!(min || max);
  const mate = { id: previous?.id ?? "m" + n, kind, child, ...(parent && { parent }),
    ...(!fixed && { base: readDatum(base) }), ...(geometric && { follower: readDatum(follower), flip }),
    ...(adjustable && { value: scalar(value) }), ...(limited && { limits: { min: scalar(min), max: scalar(max) } }) };
  const valid = parent !== child && (fixed || parent && mate.base) && (!geometric || mate.follower) &&
    (!adjustable || mate.value != null) && (!limited || mate.limits.min != null && mate.limits.max != null);
  return <div className="mc-command-stack">
    <Picker label={tr("配合类型", "Mate type")} value={kind} onChange={setKind}
      items={Object.entries(labels).map(([id, pair]) => ({ id, label: tr(...pair) }))} />
    <small>{tr("基准实例", "Parent")}</small>
    <Picker label={tr("选择实例", "Select member")} value={parent}
      items={fixed ? [{ id: "", label: tr("装配坐标系", "Assembly frame") }, ...options] : options}
      onChange={id => { setParent(id); setBase(datumDraft(picks.find(p => p.id === id)?.datum)); }} />
    {!fixed && <Datum draft={base} change={setBase} tr={tr} picked={picks.find(p => p.id === parent)?.datum} />}
    <small>{tr("从动实例", "Child")}</small>
    <Picker label={tr("选择实例", "Select member")} value={child} items={options}
      onChange={id => { setChild(id); setFollower(datumDraft(picks.find(p => p.id === id)?.datum)); }} />
    {geometric && <>
      <Datum draft={follower} change={setFollower} tr={tr} picked={picks.find(p => p.id === child)?.datum} />
      <Switch label={tr("反向", "Flip")} checked={flip} onChange={setFlip} />
    </>}
    {adjustable && <TextField label={tr("数值", "Value") + " · " + unit(kind)} value={value} change={setValue} />}
    {joint && <div className="mc-mate-datum">
      <TextField label={tr("下限", "Lower limit")} value={min} change={setMin} />
      <TextField label={tr("上限", "Upper limit")} value={max} change={setMax} />
    </div>}
    <div className="mc-command-actions">
      <Button size="sm" variant="outline" disabled={!valid} onClick={() =>
        preview([{ op: "set_mate", id: feature.id, mate }], tr("装配配合", "Assembly mate"))}>{tr("预览配合", "Preview mate")}</Button>
      {previous && <Button size="sm" variant="ghost" onClick={() =>
        preview([{ op: "remove_mate", id: feature.id, mateId: previous.id }], tr("移除配合", "Remove mate"))}>
        {tr("移除配合", "Remove mate")}</Button>}
    </div>
  </div>;
}

export function Mates({ model, view, tr, preview, motion }) {
  const { assembly, features } = model;
  const faces = view.selection.filter(p => p.kind === "faces").flatMap(p => {
    const item = assembly.instances.find(i => i.partId === p.object);
    return item ? [{ path: item.path, index: p.index }] : [];
  });
  const [open, setOpen] = useState(faces.length === 2);
  const [owner, setOwner] = useState(() => {
    if (faces.length !== 2) return assembly.root;
    return assembly.instances.findLast(i => !i.partId && faces.every(f => i.path.every((id, k) => f.path[k] === id)))?.ref ?? assembly.root;
  });
  const [selected, setSelected] = useState(null);
  const options = assembly.definitions.filter(d => d.kind === "assembly").map(d => ({ id: d.id, label: d.name + " × " + (d.quantity + d.references) }));
  const feature = features.find(f => f.id === owner);
  const picks = faces.flatMap(p => {
    const slot = assembly.instances.find(i => i.owner === owner && i.path.every((id, j) => p.path[j] === id));
    if (!slot) return [];
    const path = p.path.slice(slot.path.length);
    return [{ id: slot.member, datum: { face: p.index, ...(path.length && { path }) } }];
  });
  const mates = feature.inputs.mates ?? [];
  const current = mates.find(m => m.id === selected);
  const active = feature.kinematics?.mates.find(m => m.id === selected);
  const title = tr("配合与运动", "Mates and motion") +
    (assembly.dof == null ? "" : " · " + tr("剩余自由度", "DOF") + " " + assembly.dof);
  return <DisclosureRow expandable expandOnRowClick title={title} open={open} onToggle={() => setOpen(!open)}>
    <div className="mc-command-stack">
      {options.length > 1 && <Picker items={options} value={owner} label={tr("所属装配", "Assembly")}
        onChange={id => { setSelected(null); setOwner(id); }} />}
      {mates.map(m => <Button key={m.id} size="sm" variant="ghost" className="mc-command-row" aria-pressed={selected === m.id}
        onClick={() => setSelected(m.id)}><span>{mateLabel(m.kind, tr)} · {m.id}</span>
        <small>{[m.parent, m.child].filter(Boolean).join(" → ")}</small></Button>)}
      <Button size="sm" variant="outline" onClick={() => setSelected("")}>{tr("新建配合", "New mate")}</Button>
      {active && driven(active.kind) && <Travel key={JSON.stringify([owner, selected])}
        mate={active} owner={owner} motion={motion} tr={tr} preview={preview} assembly={assembly} />}
      {selected != null && <MateForm key={JSON.stringify([owner, selected])} feature={feature} previous={current}
        picks={picks} tr={tr} preview={preview} />}
    </div>
  </DisclosureRow>;
}
