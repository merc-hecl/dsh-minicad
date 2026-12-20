import { useEffect, useMemo, useState } from "react";

const offset = kind => kind === "faces" ? "face" : "edge";

export function sceneHit(ranges, kind, index) {
  const prefix = offset(kind);
  const range = ranges.find(item => index >= item[prefix + "Start"] && index < item[prefix + "Start"] + item[prefix + "Count"]);
  if (!range) return null;
  return { range, kind, index: index - range[prefix + "Start"], ref: range.ref, item: range.item };
}

export function selectionPatch(view, hit, extend, direct) {
  if (!hit) return { selection: [] };
  const { range, kind, index, point } = hit;
  const object = range.id;
  const selected = view.focused === object || view.selection.some(p => p.object === object);
  if (!direct && !extend && !selected && range.faceCount) return { focused: object };
  const same = item => item.object === object && item.index === index && item.kind === kind;
  const selection = extend ? view.selection.filter(item => !same(item)) : [];
  if (!extend || selection.length === view.selection.length) selection.push({ object, kind, index, point });
  return { active: object, selection };
}

export function sceneTargets(ranges, view) {
  const focus = ranges.find(item => item.id === view.focused);
  if (focus) return [
    { kind: "faces", index: focus.faceStart, count: focus.faceCount, whole: true, point: focus.center },
    { kind: "edges", index: focus.edgeStart, count: focus.edgeCount, whole: true, point: focus.center },
  ].filter(target => target.count);
  return view.selection.flatMap(pick => {
    const range = ranges.find(item => item.id === pick.object);
    return range ? [{ ...pick, index: pick.index + range[offset(pick.kind) + "Start"] }] : [];
  });
}

export function useDesignScene(project, setProject, enabled, request, showError) {
  const [scene, setScene] = useState(null);
  const [snapping, setSnapping] = useState(true);
  const [manipulator, setManipulator] = useState(null);
  const view = project?.context;
  const key = enabled && project.head ? JSON.stringify([project.id, project.modelFile, project.head, view.shown]) : null;
  const target = { projectId: project?.id, modelFile: project?.modelFile, expectedRevision: project?.head };
  useEffect(() => {
    if (!key) { setScene(null); return; }
    const controller = new AbortController();
    request("scene", target, controller.signal).then(({ ranges, previewData }) => {
      if (!controller.signal.aborted) setScene({ key, ranges, previewData });
    }).catch(error => { if (!controller.signal.aborted) showError(error); });
    return () => controller.abort();
  }, [request, key]);
  const current = key && scene?.key === key ? scene : null;
  const targets = useMemo(() => current ? sceneTargets(current.ranges, view) : [], [current, view]);
  async function update(patch) {
    try {
      const { viewVersion, ...context } = await request("set_context", { ...target, patch });
      setProject(data => data?.id === project.id && data.modelFile === project.modelFile && data.head === project.head
        ? { ...data, context, viewVersion } : data);
      return context;
    } catch (error) { showError(error); }
  }
  function pick(hit, extend, direct) {
    return update(selectionPatch(view, hit, extend, direct));
  }
  return { scene: current, targets, pick, update, snapping, setSnapping, manipulator, setManipulator };
}
