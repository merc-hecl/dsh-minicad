import { adjustmentFields } from "../shared/parameter-panel.js";
import { selectionReferences } from "./canvas-model.js";
import { CanvasBar, CanvasPanel } from "./canvas-tools.jsx";
import { ToolMenu } from "./tool-menu.jsx";
import { useCanvasEdit } from "./use-canvas-edit.js";
import { useDesignScene } from "./design-scene.js";
import React, {
  useCallback,
  useMemo,
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  Button,
  Tooltip,
  Input,
  StateDot,
  IconProjectAddOutlineRegular,
  IconBranchOutlineRegular,
  IconNewChatOutlineRegular,
  IconFlatListOutlineRegular,
  IconRefreshOutlineRegular,
  IconLayersOutlineRegular,
  IconSlidersTwoOutlineRegular,
  IconChevronLeftOutlineRegular,
  IconCloseOutlineRegular,
  IconPanelLeftOutlineRegular,
  pointerModality,
} from "@deepseek-ai/dsh-client-ui-primitives";
import { Viewport } from "./viewport.jsx";
import { errorDetail, errorKey } from "../shared/errors.js";
import { ErrorDetails, WorkbenchDialog } from "./workbench-dialog.jsx";
import { DesignNavigator } from "./design-navigator.jsx";
import { ConversationDock } from "./conversation-dock.jsx";
import { MeasurementPanel } from "./measurement-panel.jsx";
import { GeometryReferencePanel } from "./geometry-reference-panel.jsx";
import { VersionDiff } from "./version-diff.jsx";
import { VersionLibrary } from "./version-library.jsx";
import { SolidViewIcon, WireframeViewIcon, TransparentViewIcon, SelectGeometryIcon, SectionViewIcon, UndoIcon, RedoIcon } from "./viewport-tool-icons.jsx";
import { ViewPanel } from "./view-panel.jsx";
import { CommandPanel } from "./command-panel.jsx";
import { ParameterPanel } from "./parameter-panel.jsx";
import { renderPhotos } from "./render-photos.js";

const Btn = ({ children, icon: Icon, label, className = "", ...props }) => {
  const button = (
    <Button
      variant="ghost"
      size="md"
      icon={Icon && <Icon size={16} />}
      className={`mc-icon-button ${className}`}
      aria-label={label}
      {...props}
    >
      {children}
    </Button>
  );
  return label ? (
    <Tooltip label={label} portal>{button}</Tooltip>
  ) : button;
};

export function Workbench({
  locale, t, enter, back, request, addGeometryReference, focusComposer, SessionProvider, renderSlot, retainSession, sessionCatalog, workspaceCatalog, renameConversation,
  contextMenus, shortcutCatalog, useSessionStatus, forkSession,
}) {
  const workbench = useRef(null);
  const dock = useRef(null);
  const canvasPress = useRef(null);
  const initialProject = useRef(null);
  const [statusTarget, setStatusTarget] = useState(null);
  useLayoutEffect(() => {
    initialProject.current = enter(workbench.current);
  }, []);
  const language = useSyncExternalStore(
    locale.subscribe,
    locale.getSnapshot,
  ).active;
  const [projects, setProjects] = useState([]),
    [project, setProject] = useState(null);
  const [panelCollapsed, setPanelCollapsed] = useState(true);
  const [layoutWidth, setLayoutWidth] = useState("wide");
  const narrow = layoutWidth === "narrow";
  const [compactTools, setCompactTools] = useState(false);
  useLayoutEffect(() => {
    const element = workbench.current;
    let previous;
    const resize = () => {
      const next = element.clientWidth <= 760 ? "narrow" : element.clientWidth <= 1000 ? "medium" : "wide";
      setCompactTools(element.clientWidth <= 620);
      if (next === previous) return;
      previous = next;
      setLayoutWidth(next);
      if (next === "narrow") setPanelCollapsed(true);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const [picker, setPicker] = useState(null);
  const sessionState = useSyncExternalStore(sessionCatalog.subscribe, sessionCatalog.getSnapshot);
  const sessionStatuses = useSessionStatus(state => state);
  const workspaceState = useSyncExternalStore(workspaceCatalog.subscribe, workspaceCatalog.getSnapshot);
  const [renameTarget, setRenameTarget] = useState(null);
  const [renameDesignId, setRenameDesignId] = useState("");
  const [selected, setSelected] = useState(""),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(null);
  const [busy, setBusy] = useState(false),
    [running, setRunning] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectionInstant, setSelectionInstant] = useState(false);
  const [measurementResult, setMeasurementResult] = useState(null);
  const measurementKey = JSON.stringify([project?.id, project?.modelFile, project?.head]);
  const [displayMode, setDisplayMode] = useState("solid");
  const [viewOpen, setViewOpen] = useState(false);
  const [section, setSection] = useState({ axis: null, position: 0.5, flip: false });
  const [explode, setExplode] = useState(0);
  const [explodeAxis, setExplodeAxis] = useState("radial");
  const [appMenu, setAppMenu] = useState(false);
  const wire = displayMode === "wire", transparent = displayMode === "transparent";
  useLayoutEffect(() => {
    setDisplayMode("solid");
    setViewOpen(false);
    setSection({ axis: null, position: 0.5, flip: false });
    setExplode(0);
    setExplodeAxis("radial");
  }, [project?.id, project?.modelFile]);
  const [resetView, setResetView] = useState(0);
  const [modal, setModal] = useState(null),
    [value, setValue] = useState("");
  const [sessionReference, setSessionReference] = useState(null);
  const [reference, setReference] = useState(null);
  const [versionLibraryOpen, setVersionLibraryOpen] = useState(false);
  const [libraryDesign, setLibraryDesign] = useState(null);
  const [recordOpen, setRecordOpen] = useState(false), [recordHost, setRecordHost] = useState(null);
  const recordNeedsRoom = recordOpen && layoutWidth !== "wide";
  const sidebarCollapsed = panelCollapsed || recordNeedsRoom;
  const closeSessionRecord = useCallback(() => {
    setRecordOpen(false);
    workbench.current?.querySelector(".mc-session-record-toggle")?.focus({ preventScroll: true });
  }, []);
  const openSessionRecord = () => {
    setViewOpen(false); setVersionLibraryOpen(false); setDiffWorkspace(null);
    setRecordOpen(true);
  };
  const closeVersionLibrary = useCallback(() => { setVersionLibraryOpen(false); setLibraryDesign(null); }, []);
  const [diffWorkspace, setDiffWorkspace] = useState(null), [diff, setDiff] = useState(null);
  const compareKey = project?.head && project.revisions.length >= 2 ? `${project.id}:${project.modelFile}` : null;
  const diffOpen = !!compareKey && diffWorkspace === compareKey;
  const [progress, setProgress] = useState(null);
  const [operationActor, setOperationActor] = useState(null), [userOperation, setUserOperation] = useState(null);
  useLayoutEffect(() => { setUserOperation(null); setOperationActor(null); }, [project?.id, project?.modelFile, project?.activeSessionId]);
  useEffect(() => {
    if (running && userOperation && userOperation.phase !== "working") setUserOperation(null);
  }, [running, userOperation]);
  const commandKeys = useRef(null);
  const [commandPicking, setCommandPicking] = useState(false);
  const [commandTab, setCommandTab] = useState("catalog");
  const [commandsOpen, setCommandsOpen] = useState(false), [commandPreview, setCommandPreview] = useState(null);
  const previewCommand = useCallback(design => {
    if (design && (design.modelFile !== project.modelFile || design.head !== project.head)) return;
    setCommandPreview(design && { key: measurementKey, design });
  }, [measurementKey, project?.modelFile, project?.head]);
  useLayoutEffect(() => { setCommandsOpen(false); setCommandPreview(null); }, [project?.id, project?.modelFile]);
  const [parameterPanelOpen, setParameterPanelOpen] = useState(false);
  const [parameterPreview, setParameterPreview] = useState(null);
  const [panelRequest, setPanelRequest] = useState(null);
  useLayoutEffect(() => {
    setParameterPanelOpen(false);
    setParameterPreview(null);
    setPanelRequest(null);
  }, [project?.id, project?.modelFile, project?.parameterPanel?.id]);
  useEffect(() => {
    if (narrow && (versionLibraryOpen || diffOpen)) setPanelCollapsed(true);
  }, [narrow, versionLibraryOpen, diffOpen]);
  useLayoutEffect(() => {
    setSelecting(false);
    setMeasurementResult(null);
  }, [project?.id, project?.modelFile, project?.activeSessionId]);
  useEffect(() => { setDiffWorkspace(null); setDiff(null); }, [compareKey]);
  useLayoutEffect(closeVersionLibrary, [closeVersionLibrary, project?.id, project?.modelFile]);
  useLayoutEffect(() => { setRecordOpen(false); }, [project?.id, project?.activeSessionId, project?.modelFile]);
  const editing = useRef(false);
  const [incoming, setIncoming] = useState(null);
  useLayoutEffect(() => { setIncoming(null); setProgress(null); }, [project?.id, project?.modelFile, project?.head]);
  const selection = useRef(""),
    projectRef = useRef(null),
    alive = useRef(true);
  const lastStatusError = useRef("");
  selection.current = selected;
  projectRef.current = project;
  const reportOperation = useCallback(operation => {
    const current = projectRef.current;
    if (current?.id === project?.id && current?.modelFile === project?.modelFile && current?.activeSessionId === project?.activeSessionId)
      setUserOperation(operation);
  }, [project?.id, project?.modelFile, project?.activeSessionId]);
  const previewCache = useRef(null), previewRequest = useRef(null);
  const loadController = useRef(new AbortController());
  const showError = (e) => {
    if (e.name === "AbortError" || e.code === "ABORT_ERR") return;
    if (alive.current) setError({ key: e.uiKey || errorKey(e.message || ""), detail: errorDetail(e) });
  };
  const api = async (method, params = {}) => {
    const render = method === "get";
    const controller = loadController.current;
    const data = await request(method, params, render ? controller.signal : undefined);
    return render ? withPreview(data, controller) : data;
  };
  const withPreview = async (data, controller) => {
    const checkCurrent = () => {
      const current = projectRef.current;
      if (controller.signal.aborted || selection.current !== data.id ||
          (current?.id === data.id && current.modelFile === data.modelFile && current.updated > data.updated))
        throw new DOMException("Superseded model preview", "AbortError");
    };
    checkCurrent();
    if (!data.design || !data.head) return data;
    const key = JSON.stringify([data.id, data.modelFile, data.head]);
    try {
      let previewData;
      if (previewCache.current?.key === key) previewData = previewCache.current.data;
      else {
        let pending = previewRequest.current;
        if (!pending || pending.key !== key || pending.signal !== controller.signal) {
          pending = { key, signal: controller.signal };
          pending.promise = request("preview", { projectId: data.id, modelFile: data.modelFile, revision: data.head }, controller.signal);
          previewRequest.current = pending;
        }
        try { previewData = await pending.promise; }
        finally { if (previewRequest.current === pending) previewRequest.current = null; }
        checkCurrent();
        previewCache.current = { key, data: previewData };
      }
      return { ...data, design: { ...data.design, previewData } };
    } catch (error) {
      if (error.name !== "AbortError" && alive.current) {
        checkCurrent();
        setProject(data);
      }
      throw error;
    }
  };
  async function refreshList() {
    const items = await api("list");
    if (alive.current) setProjects(items);
    return items;
  }
  async function createConversation(task = project) {
    await action(async () => {
      await api("new_session", { projectId: task.id });
      if (selection.current === task.id) setProject(await api("get", { projectId: task.id }));
      else await load(task.id);
      await refreshList();
    });
  }
  async function openConversation(projectId, sessionId, operation) {
    await action(async () => {
      if (operation === "fork") {
        await api("prepare_session_fork", { projectId, sessionId });
        sessionId = await forkSession(sessionId);
      }
      await api("select_session", { projectId, sessionId });
      if (selection.current === projectId) {
        setProject(await api("get", { projectId }));
      } else await load(projectId);
      await refreshList();
    });
  }
  async function load(id) {
    setProgress(null);
    loadController.current.abort();
    loadController.current = new AbortController();
    const controller = loadController.current;
    previewCache.current = null;
    previewRequest.current = null;
    selection.current = id;
    lastStatusError.current = "";
    setError(null);
    setSelected(id);
    setLoading(true);
    setProject(null);
    setModal(null);
    setRunning(false);
    try {
      const p = await api("get", { projectId: id });
      if (selection.current === id && alive.current && controller === loadController.current) {
        setProject(p);
      }
    } catch (e) {
      showError(e);
    } finally {
      if (selection.current === id && controller === loadController.current) setLoading(false);
    }
  }
  function clearSelection() {
    setProgress(null);
    loadController.current.abort();
    loadController.current = new AbortController();
    previewCache.current = null;
    previewRequest.current = null;
    selection.current = "";
    setSelected("");
    setProject(null);
    setModal(null);
    setRunning(false);
    setLoading(false);
  }
  useEffect(() => {
    alive.current = true;
    refreshList()
      .then(async (p) => {
        if (!alive.current) return;
        const first = p.find(item => item.id === initialProject.current) || p[0];
        if (!first) { setPanelCollapsed(false); clearSelection(); return; }
        await load(first.id);
      })
      .catch((e) => {
        showError(e);
        setLoading(false);
      });
    return () => {
      alive.current = false;
      loadController.current.abort();
      previewCache.current = null;
    };
  }, []);
  useEffect(() => {
    if (!project || !workspaceState.archivedSessionIds.includes(project.activeSessionId)) return;
    const next = project.sessions.find(id => !workspaceState.archivedSessionIds.includes(id));
    if (next) openConversation(project.id, next, "select");
    else clearSelection();
  }, [workspaceState.archivedSessionIds, project?.id, project?.activeSessionId]);
  const activeSessionId = project?.activeSessionId;
  const sessionListed = !!sessionState.byId[activeSessionId];
  const sessionCatalogReady = sessionState.phase === "ready";
  useEffect(() => {
    if (!activeSessionId || (!sessionListed && !sessionCatalogReady)) return;
    let reference;
    try { reference = retainSession(activeSessionId); }
    catch (error) { showError(error); return; }
    let disposed = false;
    reference.ready
      .then(() => {
        if (!disposed) setSessionReference(reference);
      })
      .catch((e) => {
        if (!disposed) showError(e);
      });
    return () => {
      disposed = true;
      setSessionReference(null);
      reference.release();
    };
  }, [activeSessionId, sessionListed, sessionCatalogReady]);
  useEffect(() => {
    if (!selected) return;
    let disposed = false,
      timer;
    const render = async ({ id, views, timeoutMs }) => {
      if (timeoutMs <= 0) return;
      const signal = AbortSignal.any([loadController.current.signal, AbortSignal.timeout(timeoutMs)]);
      const current = () => !disposed && !signal.aborted && selection.current === selected;
      let result;
      try {
        const buffer = await request("render_preview", { id }, signal);
        if (!buffer || !current()) return;
        result = { images: await renderPhotos(buffer, views, signal) };
      } catch (error) {
        result = { error: error.message };
      }
      if (current()) await request("render_result", { id, views, ...result }, signal);
    };
    const poll = async () => {
      try {
        const state = await api("status", { projectId: selected });
        if (disposed || selection.current !== selected) return;
        setRunning(state.running);
        const current = projectRef.current;
        const sameModel = current && state.modelFile === current.modelFile;
        setOperationActor(sameModel ? state.operationActor : null);
        setProgress(sameModel ? state.progress : null);
        if (state.projects) setProjects(state.projects);
        if (state.error && state.error !== lastStatusError.current)
          setError({ key: errorKey(state.errorDetail?.zh ?? state.error), detail: state.errorDetail ?? state.error });
        lastStatusError.current = state.error || "";
        if (state.title && state.title !== projectRef.current?.title) {
          setProject((current) => current ? { ...current, title: state.title } : current);
        }
        const changed = current && (state.parameterPanelId !== (current.parameterPanel?.id ?? null) ||
          state.head !== current.head || state.modelVersion !== current.modelVersion);
        const defer = changed && sameModel && editing.current;
        setIncoming(defer ? { head: state.head } : null);
        if (current && !defer && (changed || !sameModel || state.activeSessionId !== current.activeSessionId ||
            state.viewVersion !== current.viewVersion || state.workspaceDirectory !== current.workspaceDirectory)) {
          const p = await api("get", { projectId: selected });
          if (!disposed && selection.current === selected && current === projectRef.current && !(changed && sameModel && editing.current))
            setProject(p);
        } else if (current && JSON.stringify(state.models) !== JSON.stringify(current.models)) {
          setProject(previous => previous === current ? { ...previous, models: state.models } : previous);
        }
        if (state.renderRequest) await render(state.renderRequest).catch(() => {});
        if (disposed) return;
        timer = setTimeout(poll, state.working || defer ? 500 : 3500);
      } catch (e) {
        if (!disposed) {
          showError(e);
          timer = setTimeout(poll, 5000);
        }
      }
    };
    poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [selected, project?.modelFile]);
  useEffect(() => {
    const id = selection.current;
    if (!id) return;
    api("get", { projectId: id })
      .then((p) => {
        if (alive.current && selection.current === id)
          setProject(p);
      })
      .catch(showError);
  }, [language]);
  async function action(fn) {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      showError(e);
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  function selectRevision(revision, workspaceAction) {
    if (!workspaceAction && revision === project.head) return;
    const captured = project, controller = loadController.current;
    return action(async () => {
      const data = await api(workspaceAction ? "workspace" : "restore", {
        projectId: captured.id, modelFile: captured.modelFile,
        action: workspaceAction, revision, expectedRevision: captured.head,
      });
      if (controller.signal.aborted || selection.current !== captured.id || projectRef.current?.modelFile !== captured.modelFile) return;
      controller.abort();
      const next = new AbortController();
      loadController.current = next;
      dismissVersionLibrary();
      setDiffWorkspace(null);
      setProgress(null);
      setProject(await withPreview(data, next));
      await refreshList();
    });
  }
  function selectModelFile(modelFile) {
    if (busy || modelFile === project.modelFile) return;
    const captured = project, controller = loadController.current;
    return action(async () => {
      if (versionLibraryOpen) dismissVersionLibrary();
      const model = captured.models.find(m => m.modelFile === modelFile);
      if (model?.workspace?.archived) await api("workspace", { projectId: captured.id, modelFile, expectedRevision: model.head, action: "reopen" });
      const data = await api("select_model", { projectId: captured.id, modelFile });
      if (controller.signal.aborted || selection.current !== captured.id) return;
      controller.abort();
      const next = new AbortController();
      loadController.current = next;
      setProgress(null);
      setProject(await withPreview(data, next));
    });
  }
  function dismissVersionLibrary() {
    closeVersionLibrary();
    workbench.current?.querySelector(".mc-header-version")?.focus();
  }
  function changeSection(patch) {
    setSection(current => ({ ...current, ...patch }));
  }
  async function addSelectedReferences({ note }) {
    const captured = { targets: canvas.targets, projectId: selected,
      modelFile: project.modelFile, expectedRevision: project.head, sessionId: project.activeSessionId };
    const currentContext = () => alive.current && selection.current === captured.projectId
      && projectRef.current?.modelFile === captured.modelFile && projectRef.current?.activeSessionId === captured.sessionId;
    await action(async () => {
      const args = { projectId: captured.projectId, modelFile: captured.modelFile, expectedRevision: captured.expectedRevision };
      const { items } = await api("geometry_annotation", { ...args, references: captured.targets.map(target => target.reference), note });
      if (!currentContext() || projectRef.current.head !== captured.expectedRevision) return;
      if (!addGeometryReference(captured.sessionId, items)) throw Object.assign(new Error(t("referenceInputBusy")), { uiKey: "referenceInputBusy" });
      clearGeometrySelection();
      dock.current?.reveal();
    });
  }
  function openReference(id, projectId = selected) {
    if (selection.current !== projectId) return;
    setReference({ name: project?.attachments.find((item) => item.id === id)?.name || t("pdfPreview"), url: "/api/minicad/reference?" + new URLSearchParams({ projectId, attachmentId: id }) });
    setModal("reference");
  }
  async function saveDesignName() {
    await action(async () => {
      const id = renameDesignId || selected;
      await api("rename", { projectId: id, title: value });
      await refreshList();
      if (selection.current === id) setProject(await api("get", { projectId: id }));
      setModal(null);
    });
  }
  async function refreshAppliedModel(captured) {
    if (selection.current !== captured.id || projectRef.current?.modelFile !== captured.modelFile) return;
    const data = await api("get", { projectId: captured.id, modelFile: captured.modelFile });
    if (selection.current === captured.id && projectRef.current?.modelFile === captured.modelFile) setProject(data);
    await refreshList();
  }
  const design = project?.design;
  const hasAssemblyParts = design?.parts?.length > 1;
  const commandsVisible = commandsOpen && !!project && !viewOpen && !diffOpen && !versionLibraryOpen && !recordOpen && !parameterPanelOpen;
  const sceneVisible = commandsVisible || !!design && (design.featureModel || design.geometryType !== "mesh") && !viewOpen &&
    !diffOpen && !versionLibraryOpen && !parameterPanelOpen && !explode;
  const workspace = useDesignScene(project, setProject, sceneVisible, request, showError);
  const parameterPanelKey = JSON.stringify([project?.id, project?.modelFile, project?.head, project?.parameterPanel?.id]);
  const dimensionPreview = parameterPreview?.key === parameterPanelKey && !project?.workingTreeChanged ? parameterPreview.design : null;
  const canvas = useCanvasEdit({ project, workspace, language, request, preview: dimensionPreview,
    enabled: sceneVisible && !commandsVisible && !recordOpen,
    disabled: busy || project?.workingTreeChanged, onApplied: refreshAppliedModel,
    onOperation: reportOperation, showError });
  const references = project?.activeSessionId && sessionReference?.sessionId === project.activeSessionId && selectionReferences(canvas);
  function clearGeometrySelection() {
    if (canvas?.panel !== "objects") canvas?.open(null);
    if (project.context.focused || project.context.selection.length) workspace.update({ selection: [] });
    setMeasurementResult(null);
  }
  function exitSelection() {
    clearGeometrySelection();
    setSelecting(false);
  }
  function referenceSelection() {
    if (!addGeometryReference(project.activeSessionId, references)) {
      setError({ key: "referenceInputBusy" });
      return;
    }
    clearGeometrySelection();
    dock.current?.reveal();
  }
  useEffect(() => {
    if (!panelRequest || !canvas) return;
    setPanelRequest(null);
    if (panelRequest.key === parameterPanelKey) canvas.open(panelRequest.panel, panelRequest.id);
  }, [panelRequest, !!canvas, parameterPanelKey]);
  const activeTab = commandTab === "history" && !design?.featureModel?.features.length ||
    commandTab === "properties" && !project?.context.active ? "catalog" : commandTab;
  const scenePicking = commandsVisible ? commandPicking : !!canvas && selecting && canvas.panel !== "parameters";
  const outputPicked = selecting && canvas?.targets.length > 0 && canvas.targets.length === canvas.view.selection.length;
  const selectionTool = outputPicked && (canvas.panel === "annotation" || canvas.panel === "measure" && canvas.targets.length <= 2)
    ? canvas.panel : null;
  useEffect(() => {
    if (!selectionTool && (canvas?.panel === "annotation" || canvas?.panel === "measure" && canvas.view.selection.length)) canvas.open(null);
  }, [selectionTool, canvas?.panel, canvas?.view.selection.length]);
  useEffect(() => {
    if (canvas?.panel && (narrow || selecting && layoutWidth === "medium")) setPanelCollapsed(true);
  }, [canvas?.panel, layoutWidth, selecting]);
  function openCommands(tab, feature) {
    setParameterPanelOpen(false); setViewOpen(false); setRecordOpen(false);
    setSelecting(false);
    if (narrow) setPanelCollapsed(true);
    if (commandsVisible && !feature) { commandKeys.current?.(null, tab); return; }
    if ((feature ?? null) !== project.context.editing) workspace.update({ editing: feature ?? null });
    canvas?.open(null);
    setCommandTab(tab);
    setCommandsOpen(true);
  }
  function closeCommands() {
    if (project.context.editing || project.context.focused || project.context.selection.length)
      workspace.update({ editing: null, selection: [] });
    setCommandsOpen(false);
  }
  const displayModes = diffOpen ? ["solid", "wire"] : ["solid", "wire", "transparent"];
  const currentDisplayMode = diffOpen && transparent ? "solid" : displayMode;
  const modeLabel = mode => t(mode === "transparent" ? "transparentView" : mode);
  const parameterPanelVisible = canvas?.panel === "parameters" || parameterPanelOpen && !!project?.parameterPanel && !viewOpen && !diffOpen && !versionLibraryOpen && !selecting && !recordOpen;
  const tr = (zh, en) => language === "zh" ? zh : en;
  editing.current = !!(commandsVisible || parameterPanelVisible || canvas?.hasChanges || canvas?.locked || canvas?.panel ||
    selecting && canvas?.selected || versionLibraryOpen || diffOpen || busy);
  const designBlocked = !project || busy || diffOpen || versionLibraryOpen;
  const travelBlocked = designBlocked || !!canvas?.locked || project?.workingTreeChanged;
  function travel(method) {
    if (travelBlocked || !(method === "undo" ? project.canUndo : project.canRedo)) return;
    if (commandsVisible) commandKeys.current?.(null, method);
    else if (canvas) canvas.travel(method);
    else action(async () => {
      await api(method, { projectId: project.id, modelFile: project.modelFile, expectedRevision: project.head });
      await refreshAppliedModel(project);
    });
  }
  function openTask(start) {
    if (commandsOpen) closeCommands();
    canvas?.open(null);
    setParameterPanelOpen(false);
    setRecordOpen(false);
    setViewOpen(false);
    if (selecting) exitSelection();
    start();
  }
  const nextDisplayMode = displayModes[(displayModes.indexOf(currentDisplayMode) + 1) % displayModes.length];
  function closeDimensions() {
    setParameterPanelOpen(false);
    setPanelRequest(null);
    canvas?.open(null);
  }
  function openCanvasPanel(panel, id) {
    if (canvas) return canvas.open(canvas.panel === panel && !id ? null : panel, id);
    openTask(() => {
      if (panel === "parameters" && !design?.featureModel) return setParameterPanelOpen(true);
      setExplode(0);
      setPanelRequest({ key: parameterPanelKey, panel, id });
    });
  }
  const adjustDimensions = id => openCanvasPanel("parameters", id);
  const hasDimensions = project && (canvas?.fields ?? adjustmentFields(project)).length > 0;
  const reset = { id: "reset", label: t("resetView"), icon: IconRefreshOutlineRegular, run: () => setResetView(value => value + 1) };
  const display = { id: "display", label: t("displayMode") + " · " + modeLabel(currentDisplayMode),
    icon: currentDisplayMode === "wire" ? WireframeViewIcon : currentDisplayMode === "transparent" ? TransparentViewIcon : SolidViewIcon,
    ariaLabel: t("switchDisplayMode", { mode: modeLabel(nextDisplayMode) }), run: () => setDisplayMode(nextDisplayMode) };
  const record = { id: "record", label: t("sessionRecord"), icon: IconFlatListOutlineRegular, selected: recordOpen, panelId: "mc-session-record-host",
    disabled: busy || !project?.activeSessionId || sessionReference?.sessionId !== project.activeSessionId,
    run: () => recordOpen ? closeSessionRecord() : openTask(openSessionRecord) };
  const undo = { id: "undo", label: tr("撤销","Undo"), icon: UndoIcon, disabled: travelBlocked || !project?.canUndo, run: () => travel("undo") };
  const redo = { id: "redo", label: tr("重做","Redo"), icon: RedoIcon, disabled: travelBlocked || !project?.canRedo, run: () => travel("redo") };
  const objects = { id: "objects", label: tr("零件树","Parts tree"), icon: IconLayersOutlineRegular,
    selected: canvas?.panel === "objects", disabled: designBlocked || !design || design.geometryType === "mesh",
    run: () => openCanvasPanel("objects") };
  const dimensions = { id: "dimensions", label: t("parameterPanel"), icon: IconSlidersTwoOutlineRegular, selected: parameterPanelVisible,
    disabled: travelBlocked || !hasDimensions, run: () => parameterPanelVisible ? closeDimensions() : adjustDimensions() };
  const select = { id: "select", label: t("selectGeometry"), icon: SelectGeometryIcon, selected: selecting,
    disabled: designBlocked || !project?.head || design?.geometryType === "mesh" || explode > 0,
    run: () => {
      if (selecting) return exitSelection();
      openTask(() => { setSelectionInstant(false); setSelecting(true); });
    } };
  const sectionView = { id: "section", label: t("sectionView"), icon: SectionViewIcon, selected: viewOpen,
    disabled: designBlocked || !project?.head, run: () => openTask(() => setViewOpen(!viewOpen)) };
  const primary = compactTools ? [objects, dimensions, select] : [undo, redo, reset, display, objects, dimensions, select, sectionView, record];
  const commandAction = (id, label, disabled) => ({
    id, label, disabled, selected: commandsVisible && activeTab === id,
    run: () => commandsVisible && activeTab === id ? closeCommands() : openCommands(id),
  });
  const tools = project ? [
    ...(compactTools ? [undo, redo, reset, display, sectionView, record] : []),
    commandAction("catalog", tr("CAD 命令","CAD commands"), designBlocked),
    { id: "fit", label: tr("装配检查","Fit check"), selected: canvas?.panel === "fit", disabled: designBlocked || !hasAssemblyParts || design.geometryType === "mesh",
      run: () => openCanvasPanel("fit") },
    { id: "compare", label: t("compareVersion"), selected: diffOpen,
      disabled: !compareKey,
      run: () => openTask(() => { closeVersionLibrary(); setDiffWorkspace(diffOpen ? null : compareKey); }) },
    commandAction("history", tr("建模历史","Modeling history"), designBlocked || !design?.featureModel?.features.length),
    commandAction("parameters", tr("参数与公式","Parameters and formulas"), designBlocked),
    narrow && { id: "new", label: t("newSession"), disabled: busy, run: () => createConversation(project) },
  ].filter(Boolean) : [];
  const toolButton = item => <Btn key={item.id} icon={item.icon} label={item.label} aria-label={item.ariaLabel ?? item.label}
    className={item.id === "record" ? "mc-session-record-toggle" : ""}
    aria-expanded={item.panelId ? item.selected : undefined} aria-controls={item.selected ? item.panelId : undefined}
    aria-pressed={item.selected} disabled={item.disabled} onClick={item.run} />;
  const parameterPreviewDesign = parameterPanelVisible ? dimensionPreview : null;
  const commandPreviewDesign = commandsVisible && commandPreview?.key === measurementKey ? commandPreview.design : null;
  const displayedDesign = versionLibraryOpen ? libraryDesign : diffOpen ? design : commandPreviewDesign || parameterPreviewDesign || workspace.scene || design;
  const revision = versionLibraryOpen ? libraryDesign?.revision ?? project?.head : project?.head;
  const frameKey = project && JSON.stringify([project.id, project.modelFile, versionLibraryOpen ? revision : null, displayedDesign?.checkpoint]);
  const viewExtent = useMemo(() => {
    if (!viewOpen) return null;
    const positions = displayedDesign?.previewData?.positions;
    if (!positions?.length) return null;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let index = 0; index < positions.length; index += 3)
      for (let axis = 0; axis < 3; axis++) {
        const value = positions[index + axis];
        if (value < min[axis]) min[axis] = value;
        if (value > max[axis]) max[axis] = value;
      }
    return { min, max };
  }, [viewOpen, displayedDesign?.previewData]);
  const displayedDiff = diffOpen && diff?.projectId === project?.id && diff?.modelFile === project?.modelFile ? diff : null;
  return (
    <div
      ref={workbench}
      className="mc-workbench"
      data-layout-width={layoutWidth}
      data-selecting={selecting || undefined}
      data-canvas-panel={!selectionTool && canvas?.panel || undefined}
      data-project-panel-collapsed={sidebarCollapsed || undefined}
      data-version-library-open={versionLibraryOpen || undefined}
      data-session-record-open={recordOpen || undefined}
      data-native-dialog-open={!!renameTarget || !!picker || undefined}
      lang={language === "zh" ? "zh" : "en"}
      tabIndex={-1}
      onPointerDownCapture={event => {
        canvasPress.current = event.isPrimary && event.button === 0 && event.target.matches("#mc-view-model-panel > canvas")
          ? { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false } : null;
      }}
      onPointerMoveCapture={event => {
        const press = canvasPress.current;
        if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4) press.moved = true;
      }}
      onPointerCancelCapture={() => { canvasPress.current = null; }}
      onPointerDown={event => {
        if (event.target.matches("#mc-view-model-panel > canvas")) {
          workbench.current?.focus({ preventScroll: true });
        }
      }}
      onClick={event => {
        const press = canvasPress.current;
        if (!selecting && !commandsVisible && !event.defaultPrevented && event.detail === 1 && press && !press.moved
          && Math.hypot(event.clientX - press.x, event.clientY - press.y) <= 4
          && event.target.matches("#mc-view-model-panel > canvas")) dock.current?.dismiss();
      }}
      onDoubleClick={event => {
        if (!versionLibraryOpen && event.target.matches("#mc-view-model-panel > canvas")) {
          event.preventDefault();
          if (!selecting && !commandsVisible && !canvas?.panel) dock.current?.reveal({ x: event.clientX, y: event.clientY });
        }
      }}
      onKeyDown={event => {
        if (recordOpen && event.key === "Escape" && !event.defaultPrevented && !event.isComposing
          && !event.target.closest('input,textarea,[contenteditable="true"],[role="dialog"],[role="menu"],[data-trigger-menu]')) {
          event.preventDefault(); closeSessionRecord(); return;
        }
        if (versionLibraryOpen && event.key === "Escape" && !event.defaultPrevented
          && !event.target.closest('[role="dialog"],[role="menu"]')) {
          event.preventDefault();
          dismissVersionLibrary();
          return;
        }
        if (!event.defaultPrevented && !event.isComposing && !event.target.closest('input,textarea,[contenteditable="true"],[role="dialog"],[role="menu"]')) {
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" && !designBlocked) {
            event.preventDefault(); openCommands("catalog"); return;
          }
          if (!designBlocked && (event.ctrlKey || event.metaKey) && ["z","y"].includes(event.key.toLowerCase())) {
            event.preventDefault();
            if (!event.repeat) travel(event.shiftKey || event.key.toLowerCase() === "y" ? "redo" : "undo");
            return;
          }
        }
        if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing &&
          event.target.closest(".mc-command-panel input,.mc-canvas-panel input")) {
          event.preventDefault(); event.target.blur(); workbench.current.focus({ preventScroll: true }); return;
        }
        if (commandsVisible && !event.isComposing && !event.defaultPrevented &&
          !event.target.closest('input,textarea,[contenteditable="true"],[role="dialog"],[role="menu"],[data-trigger-menu]')) {
          commandKeys.current?.(event);
          if (event.defaultPrevented) return;
        }
        if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented &&
          !event.target.closest('input,textarea,[contenteditable="true"],[role="dialog"],[role="menu"],[data-trigger-menu]')) {
          if (parameterPanelVisible || viewOpen) {
            event.preventDefault(); closeDimensions(); setViewOpen(false); return;
          }
        }
        if (canvas && event.key === "Escape" && !event.isComposing && !event.defaultPrevented &&
          !event.target.closest('input,textarea,[contenteditable="true"],[role="dialog"],[role="menu"],[data-trigger-menu]')) {
          if (selecting && canvas.selected) clearGeometrySelection();
          else if (selecting) exitSelection();
          else if (canvas.panel) canvas.open(null);
          else if (!sidebarCollapsed) setPanelCollapsed(true);
          else { dock.current?.keyDown(event); return; }
          event.preventDefault();
          return;
        }
        dock.current?.keyDown(event);
        if (event.defaultPrevented) return;
        if (diffOpen && event.key === "Escape" && !event.defaultPrevented && !event.target.closest('[role="dialog"],[role="menu"]')) { event.preventDefault(); setDiffWorkspace(null); }
      }}
    >
      <Viewport
        id="mc-view-model-panel"
        frameKey={frameKey}
        sidebarCollapsed={sidebarCollapsed}
        design={displayedDesign}
        sourceDesign={project?.design}
        diff={displayedDiff}
        wire={wire}
        transparent={!diffOpen && transparent}
        section={section.axis ? section : null}
        explode={commandsVisible ? 0 : explode}
        explodeAxis={explodeAxis}
        followPreview={!parameterPreviewDesign && !commandPreviewDesign && !canvas?.hasChanges}
        canvasEdit={canvas}
        selecting={scenePicking && !!workspace.scene && !canvas?.preview && !commandPreviewDesign && !modal && !appMenu}
        manipulator={commandsVisible ? workspace.manipulator : null}
        snapRanges={commandsVisible && workspace.snapping ? workspace.scene?.ranges : null}
        targets={workspace.targets}
        selectionInstant={selectionInstant}
        pickingDisabled={busy || versionLibraryOpen}
        measurementResult={selectionTool === "measure" && canvas.targets.length === 2 ? measurementResult : null}
        onPick={(hit, extend, direct) => {
          setSelectionInstant(extend);
          if (!hit && canvas) return clearGeometrySelection();
          workspace.pick(hit, extend, !canvas || canvas.directPick || direct);
        }}
        selectionTools={selectionTool && <div className="mc-selection-body">
          {selectionTool === "measure" ?
            <MeasurementPanel targets={canvas.targets} onClose={() => canvas.open(null)} project={project}
              request={request} onResult={setMeasurementResult} t={t} /> :
            <GeometryReferencePanel targets={canvas.targets} busy={busy} error={error} onClose={() => canvas.open(null)}
              onRemove={reference => workspace.update({ selection: canvas.view.selection.filter((_, i) => canvas.targets[i].reference !== reference) })}
              onAdd={addSelectedReferences} t={t} />}
        </div>}
        resetToken={resetView}
        t={t}
        onError={() => setError({ key: "webglError" })}
      />
      <header className="mc-header">
        <div className="mc-header-app mc-panel">
          <Btn
            icon={IconChevronLeftOutlineRegular}
            label={t("back")}
            disabled={busy}
            onClick={() => action(() => back(workbench.current))}
          />
          <Btn className="mc-library-toggle" icon={IconPanelLeftOutlineRegular}
            label={t(sidebarCollapsed ? "expandProjects" : "collapseProjects")}
            aria-expanded={!sidebarCollapsed} aria-controls="mc-design-library"
            onClick={() => {
              if ((narrow || recordNeedsRoom) && sidebarCollapsed) { closeVersionLibrary(); setDiffWorkspace(null); setRecordOpen(false); }
              if (narrow && sidebarCollapsed && commandsVisible) closeCommands();
              if ((narrow || selecting && layoutWidth === "medium") && sidebarCollapsed) canvas?.open(null);
              setPanelCollapsed(!sidebarCollapsed);
            }} />
          <div className="mc-header-document">
            <span className="mc-crumb" title={project?.title || t("app")}>
              {project?.title || t("app")}
            </span>
            {project && incoming && <Button variant="outline" size="sm" disabled={busy}
              onClick={() => action(() => refreshAppliedModel(project))}>
              {incoming.head === project.head ? tr("刷新", "Refresh") : tr("加载", "Load") + " v" + incoming.head}
            </Button>}
            {project && <Btn className="mc-header-version" icon={narrow && project.head ? null : IconBranchOutlineRegular}
              label={project.head > 0 ? `${t("versionLibrary")} · ${t("current")} v${project.head}` : t("versionLibrary")}
              aria-expanded={versionLibraryOpen} aria-controls={versionLibraryOpen ? "mc-version-library" : undefined}
              onClick={() => openTask(() => { setDiffWorkspace(null); setLibraryDesign(null); setVersionLibraryOpen(value => !value); })}>{project.head ? "v" + project.head : null}</Btn>}
          </div>
          {project && sidebarCollapsed && !narrow && <Btn icon={IconNewChatOutlineRegular}
            label={t("newSession")} disabled={busy} onClick={() => createConversation(project)} />}
        </div>
        <div ref={setStatusTarget} className="mc-header-status" />
        {project && <nav className="mc-header-actions mc-panel" aria-label={t("workbenchTools")}>
          {primary.map(item => <React.Fragment key={item.id}>
            {!narrow && ["reset", "objects", "record"].includes(item.id) && <span className="mc-toolbar-section" aria-hidden="true" />}
            {toolButton(item)}
          </React.Fragment>)}
          <ToolMenu className={compactTools ? "mc-icon-button mc-session-record-toggle" : "mc-icon-button"}
            label={tr("更多","More")} actions={tools} active={tools.some(item => item.selected)} />
          {renderSlot("minicad.directoryActions", { absolutePath: project.workspaceDirectory,
            projectId: project.id, modelFile: project.modelFile, hasModel: !!design?.metrics?.solidCount, onMenuOpenChange: setAppMenu })}
        </nav>}
      </header>
      <aside id="mc-design-library" className="mc-sidebar mc-panel" aria-label={t("projects")}
        aria-hidden={sidebarCollapsed} inert={sidebarCollapsed ? "" : undefined} data-instant={!pointerModality() || undefined}>
          <DesignNavigator projects={projects} selected={selected} currentSessionId={project?.activeSessionId} language={language} t={t}
            sessionState={sessionState} sessionStatuses={sessionStatuses} workspaceState={workspaceState} renderTaskSlot={renderSlot}
            contextMenus={contextMenus} shortcutCatalog={shortcutCatalog}
            onRenameSession={(sessionId, currentTitle) => setRenameTarget({ sessionId, currentTitle })}
            pickerBusy={!!picker || busy}
            onCreate={() => { if (!busy) { setError(null); setPicker({ type: "open" }); } }}
            onRename={task => { setError(null); setRenameDesignId(task.id); setValue(task.title); setModal("rename"); }}
            onFork={task => { setError(null); setPicker({ type: "saveAs", project: task }); }}
            onNewSession={createConversation}
            onRemove={async task => {
              await api("close_design", { projectId: task.id });
              const items = await refreshList();
              if (selection.current === task.id) { if (items[0]) await load(items[0].id); else clearSelection(); }
            }}
            onOpen={(...args) => { if (narrow) setPanelCollapsed(true); return openConversation(...args); }} attachments={project?.attachments || []} onReference={openReference} />
      </aside>
      {renderSlot("minicad.directoryFlow", {
        open: !!picker, busy,
        onPicked: async path => {
          const captured = picker;
          await action(async () => {
            const design = captured.type === "saveAs"
              ? await api("fork_project", { projectId: captured.project.id, path })
              : await api("open_design", { path });
            await refreshList(); await load(design.id);
          });
          setPicker(null);
        },
        onCancel: () => setPicker(null),
        onError: message => { setPicker(null); showError(new Error(message)); },
      })}
      {loading && (
        <div className="mc-empty">
          <span role="status" className="mc-loading"><StateDot state="ongoing" />{t("loading")}</span>
        </div>
      )}
      {canvas && selecting && !parameterPanelVisible && <CanvasBar canvas={canvas} commands={openCommands}
        reference={references ? referenceSelection : null} clear={clearGeometrySelection} exit={exitSelection} />}
      {canvas?.panel && !selectionTool && canvas.panel !== "parameters" && <CanvasPanel
        key={measurementKey + canvas.panel + (canvas.focus ?? "")} canvas={canvas} commands={openCommands}
        selectObject={() => setSelecting(true)} />}
      {commandsVisible && <CommandPanel tab={activeTab} setTab={setCommandTab} key={measurementKey} project={project} language={language} request={request} t={t}
        disabled={busy || project.workingTreeChanged}
        workspace={workspace} commandKeys={commandKeys} onPicking={setCommandPicking} adjustDimensions={adjustDimensions}
        onClose={closeCommands} onOperation={reportOperation} preview={commandPreviewDesign} onPreview={previewCommand}
        onApplied={refreshAppliedModel} />}
      {parameterPanelVisible && <ParameterPanel
        key={parameterPanelKey} project={project} language={language} canvas={canvas} commands={openCommands}
        previewKey={parameterPanelKey} preview={parameterPreviewDesign} onPreview={setParameterPreview}
        disabled={busy || project.workingTreeChanged} request={request} t={t} onClose={closeDimensions}
        onOperation={reportOperation}
        onApplied={refreshAppliedModel} />}
      {viewOpen && project?.head > 0 && <ViewPanel section={section} explode={explode} explodeAxis={explodeAxis}
        explodeAvailable={(design?.parts?.length || 0) > 1} extent={viewExtent}
        onSection={changeSection} onExplode={setExplode} onExplodeAxis={setExplodeAxis}
        onClose={() => setViewOpen(false)} t={t} />}
      {diffOpen && <VersionDiff key={compareKey} project={project} request={request}
        onResult={setDiff} onClose={() => setDiffWorkspace(null)} t={t} language={language} />}
      {versionLibraryOpen && project && <VersionLibrary key={`${project.id}:${project.modelFile}`} project={project} progress={progress}
        request={request} language={language} disabled={busy} onModel={selectModelFile}
        onClose={dismissVersionLibrary} onSelect={selectRevision} onPreview={setLibraryDesign} t={t} />}
      <div id="mc-session-record-host" className="mc-session-record-host" ref={setRecordHost} />
      <ConversationDock key={project?.activeSessionId || "none"} modelFile={project?.modelFile} ref={dock} t={t} hidden={versionLibraryOpen}
        embedded={recordOpen}
        running={running} operationActor={operationActor} userOperation={userOperation} statusTarget={statusTarget} revision={project?.head || 0} latestRevision={project?.revisions[0]?.revision || 0}
        onSessionRecord={() => openTask(openSessionRecord)} onReveal={closeSessionRecord}
        onFocusComposer={() => { const sessionId = project?.activeSessionId; if (sessionId) focusComposer(sessionId); }}
        onStart={() => { setError(null); setUserOperation(current => current?.phase === "working" ? current : null); }}
        onCancel={actor => api("cancel", { projectId: selected, actor, modelFile: project?.modelFile,
          sessionId: project?.activeSessionId }).catch(showError)}>
        {callbacks => <>
        {sessionReference && project && sessionReference.sessionId === project.activeSessionId ? (
          <SessionProvider session={sessionReference}>
            {renderSlot("minicad.composer", { ...callbacks, record: {
              host: recordHost, open: recordOpen, title: project.title, onClose: closeSessionRecord,
            } })}
          </SessionProvider>
        ) : selected || loading ? <span role="status" className="mc-loading mc-muted"><StateDot state="ongoing" />{t("loading")}</span> : (
          <Btn icon={IconProjectAddOutlineRegular} label={t("openDesignFolder")} onClick={() => setPicker({ type: "open" })} />
        )}
        </>}
      </ConversationDock>
      {renderSlot("minicad.session.renameDialog", { renameTarget, onSettleRename: () => setRenameTarget(null),
        onRenameSession: renameConversation })}
      {modal && (
        <WorkbenchDialog
          key={modal}
          title={t(modal === "reference" ? "pdfPreview" : modal === "rename" ? "renameDesign" : modal)}
          className={modal === "reference" ? "mc-wide" : ""}
          busy={busy}
          error={error}
          onClose={() => setModal(null)}
          t={t}
          footer={modal === "rename" ? (
            <>
              <Button variant="outline" disabled={busy} onClick={() => setModal(null)}>
                {t("cancel")}
              </Button>
              <Button
                variant="primary"
                disabled={busy || !value.trim()}
                icon={busy ? <StateDot state="ongoing" /> : undefined}
                onClick={saveDesignName}
              >
                {t(busy ? "working" : "rename")}
              </Button>
            </>
          ) : undefined}
        >
          {modal === "rename" && (
            <label className="mc-name-field" htmlFor="mc-design-name">
              <span>{t("name")}</span>
              <Input
                id="mc-design-name"
                data-modal-autofocus
                disabled={busy}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
                    e.preventDefault();
                    if (value.trim()) saveDesignName();
                  }
                }}
              />
            </label>
          )}
          {modal === "reference" &&
            (reference ? (
              <iframe className="mc-reference" title={reference.name} src={reference.url} />
            ) : (
              <span role="status" className="mc-loading"><StateDot state="ongoing" />{t("loading")}</span>
            ))}
        </WorkbenchDialog>
      )}
      {error && !modal && selectionTool !== "annotation" && (
        <div role="alert" className="mc-error mc-panel">
          <div className="mc-error-head">
            <span>{t(error.key)}</span>
            <Btn
              icon={IconCloseOutlineRegular}
              aria-label={t("close")}
              onClick={() => setError(null)}
            />
          </div>
          {error.detail && <ErrorDetails detail={error.detail} t={t} />}
        </div>
      )}
    </div>
  );
}
