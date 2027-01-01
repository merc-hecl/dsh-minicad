import React, { useState } from "react";
import { Button, Menu, IconChevronDownOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";

export const fields = {
  members: "装配实例",
  mates: "装配配合",
  diameter: "孔径", x: "X 偏移", y: "Y 偏移", boreDiameter: "沉孔直径", sinkDiameter: "锥口直径",
  normal: "法向", xDir: "X 方向", length: "长度", width: "宽度", height: "高度", radius: "半径", bottomRadius: "底面半径", topRadius: "顶面半径", majorRadius: "主半径", minorRadius: "截面半径", topLength: "顶面长度",
  angle: "角度", innerRadius: "内半径", outerRadius: "外半径", body: "对象", tool: "工具体", bodies: "对象组", profile: "轮廓", both: "双向", taper: "拔模角", axis: "轴", outline: "外轮廓",
  sections: "截面组", ruled: "直纹", path: "路径", twist: "扭转角", translational: "平移扫掠", edges: "边", start: "起点", end: "终点",
  outward: "向外抽壳", sharpCorners: "转角方式", startTangent: "起始切向", smooth: "截面间插值", up: "上方向", endScale: "末端比例",
  law: "半径分布", setback: "退让距离", distance: "距离", length2: "第二距离", reference: "参考面", thickness: "厚度", openings: "开口面",
  walls: "壁面", wallThickness: "壁厚", faces: "面", plane: "平面", sheet: "曲面", curves: "曲线组", direction: "方向", by: "位移",
  depth: "深度", boreRadius: "沉孔半径", boreDepth: "沉孔深度", sinkRadius: "锥孔半径", points: "点列", xSpacing: "X间距", ySpacing: "Y间距", xCount: "X数量", yCount: "Y数量", count: "数量",
  spacing: "间距", factor: "比例", origin: "原点", ends: "终点列", rx: "X半径", ry: "Y半径", sides: "边数", fillet: "圆角", text: "文字", size: "字高", profiles: "轮廓组", outer: "外环", holes: "内环", face: "面",
  closed: "闭合", center: "中心", startAngle: "起始角", through: "经过点", sagitta: "矢高", tangent: "切向", endAngle: "终止角", tangents: "切向组", pitch: "螺距", endRadius: "末端半径",
  edge: "边", tolerance: "公差", point: "点", endTangent: "末端切向", wire: "线框", other: "另一条边", grid: "点阵", first: "第一对象", second: "第二对象", u: "U向曲线", v: "V向曲线",
  keep: "保留点", rails: "导轨组", rail: "导轨", sheets: "曲面组", line: "折弯线", kFactor: "K因子", lengths: "长度组", index: "索引", sources: "来源组", source: "来源",
  color: "颜色", density: "密度", step: "步长", label: "标记", stripes: "条纹数", file: "文件", fraction: "保留比例",
};
export const title = key => key.replace(/([A-Z])/g, " $1").replace(/^./, s => s.toUpperCase());

export function issueLabel(issue, tr) {
  const name = key => tr(fields[key] ?? key, title(key));
  const key = name(issue.key);
  if (issue.reason === "required") return key + tr("必填", " required");
  if (issue.other) return key + tr("与", " and ") + name(issue.other) + tr("冲突", " conflict");
  const range = [issue.min != null && "≥ " + issue.min, issue.exclusiveMin != null && "> " + issue.exclusiveMin,
    issue.max != null && "≤ " + issue.max, issue.exclusiveMax != null && "< " + issue.exclusiveMax,
    issue.nonzero && "≠ 0", issue.minItems != null && tr("数量 ≥ ", "count ≥ ") + issue.minItems].filter(Boolean).join(", ");
  return key + " " + (range || tr("无效", "invalid"));
}

export function Picker({ value, label, items, onChange, disabled }) {
  const [open, setOpen] = useState(false);
  return <Menu portal dense autoFocus minWidthFromAnchor className="mc-inspection-model-menu" open={open}
    onClose={() => setOpen(false)} items={items} selectedIds={items.some(item => item.id === value) ? [value] : []}
    anchor={<Button type="button" variant="outline" className="mc-inspection-model-picker" size="sm" aria-expanded={open}
      disabled={disabled || !items.length} onClick={() => setOpen(!open)}>
      <span>{items.find(item => item.id === value)?.label || label}</span><IconChevronDownOutlineRegular size={14} />
    </Button>}
    onSelect={id => { setOpen(false); onChange(id); }} />;
}
