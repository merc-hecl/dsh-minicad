import { useEffect, useMemo, useState } from "react";

const offset = kind => kind === "faces" ? "face" : "edge";

export function sceneTargets(ranges, view) {
  const focus = ranges.find(item => item.id === view.focused);
  if (focus) return [
    { kind: "faces", index: focus.faceStart, count: focus.faceCount, whole: true },
    { kind: "edges", index: focus.edgeStart, count: focus.edgeCount, whole: true },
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
  function pick(hit, extend, mode) {
    if (!hit) return update({ selection: [] });
    const prefix = offset(hit.kind);
    const object = current?.ranges.find(range => hit.index >= range[prefix + "Start"] &&
      hit.index < range[prefix + "Start"] + range[prefix + "Count"]);
    if (!object) return;
    if ((mode === "part" || mode === "auto" && object.id !== view.focused && !view.selection.some(p => p.object === object.id)) && object.faceCount && !extend) return update({ focused: object.id });
    const index = hit.index - object[prefix + "Start"];
    const same = item => item.object === object.id && item.index === index && item.kind === hit.kind;
    const selection = extend ? view.selection.filter(item => !same(item)) : [];
    if (!extend || selection.length === view.selection.length)
      selection.push({ object: object.id, kind: hit.kind, index, point: hit.point });
    return update({ active: object.id, selection });
  }
  return { scene: current, targets, pick, update, snapping, setSnapping, manipulator, setManipulator };
}
