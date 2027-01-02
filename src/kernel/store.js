import { DatabaseSync } from "node:sqlite";
import { values } from "../shared/parameters.js";
import { assemblyMobility } from "../shared/relationships.js";
import { drawingSchema } from "../shared/sketch.js";
import { validate } from "../shared/cad-schema.js";
import { archiveWorkspace, forkWorkspace } from "./workspaces.js";
import { externalBytes, externalOrigins, externalSummary, stageWriteBack } from "./external.js";
import { dimensionFields, requireDimensions } from "../shared/dimensions.js";
import { designObjects, designContext, updateView, rebuiltView } from "../shared/design.js";
import { changedMetrics, reviewChanges } from "./change-review.js";
import { appendErrorDetail, localizedError } from "../shared/errors.js";
import { defaultIdFormats, validateIdFormat } from "../shared/geometry-ids.js";
import fs from "node:fs";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { zipSync } from "fflate";
import {
  atomicWrite,
  fileBytes,
  hashFile,
  geometryFile,
  inside,
  jsonBytes,
  readJson,
  readModelState,
} from "./files.js";
import { encodePreview, decodePreview, previewInfo, PREVIEW_VERSION } from "../shared/preview.js";
import { ProcessJournal } from "./process.js";
import { projectArchive } from "./project-archive.js";
import { handoff } from "./handoff.js";
import { deliveryParts, productSummary } from "../shared/delivery.js";
import { isMetadataEdit, repairsSchema } from "../shared/features.js";
import { inspectDesign } from "./inspection-plan.js";
import { readApi } from "./api.js";
import { format, isDeepStrictEqual } from "node:util";
import { definePanel, nativePanelChanges, panelRecipeKind, supportedPanelRecipes, panelValues, panelView, panelChanges, panelChangeSummary } from "../shared/parameter-panel.js";
const kernel = () => import("./model.js");
const relationshipKernel = () => import("./relationships.js");
const now = () => Date.now() / 1000;
const id = () => randomUUID().replaceAll("-", "");
const portable = (path) => path.split(sep).join("/");
const stem = (name) => name.slice(0, -extname(name).length);
const nextRevision = (model) => (model?.revisions.at(-1)?.revision ?? 0) + 1;
const cleanName = (name) =>
  String(name)
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/[ .]+$/g, "")
    .trim()
    .slice(0, 100) || "design";
const equalBytes = (a, b) =>
  a === null ? b === null : b !== null && a.equals(b);

function metadataOnly(operations) {
  return Array.isArray(operations) && operations.length > 0 &&
    operations.every(item => item?.op === "properties" || isMetadataEdit(item));
}

function preservesPanel(operations, model) {
  if (metadataOnly(operations)) return true;
  return model && Array.isArray(operations) && operations.length > 0 && operations.every(item =>
    ["set_dimension", "rebuild"].includes(item?.op) ||
    item?.op === "set_parameter" && model.parameters.some(p => p.id === item.id && isDeepStrictEqual(p.definition, item.value)));
}

function savedPanel(snapshot) {
  const path = snapshot && join(snapshot.folder, "panel.json");
  if (!path || !fs.existsSync(path)) return null;
  const panel = readJson(path);
  return panelRecipeKind(panel) ? panel : null;
}

async function evaluateRecipe(api, args, { directory, shape, relationships, edit, revision, scope, resourceRead = () => {}, checkpoint, log, featureContext }) {
  if (args.featureOperations !== undefined) {
    const { editFeatures, editDirectMetadata } = await import("./features.js");
    const state = featureContext.base?.state;
    if (state && !state.featureModel && metadataOnly(args.featureOperations))
      return { ...editDirectMetadata(state, shape, args.featureOperations), relationships };
    const operations = args.featureOperations.map(item => item.op === "set_parameter" ? api.values(item, args.parameters) : item);
    return { ...editFeatures({ ...featureContext, directory, resourceRead, current: shape, operations, checkpoint }), relationships };
  }
  if (args.relationshipOperations !== undefined) {
    const { editRelationships } = await relationshipKernel();
    return editRelationships(shape, relationships, api.values(args.relationshipOperations, args.parameters));
  }
  const resources = {};
  if (edit) {
    const operations = api.normalizeOperations(api.values(args.operations, args.parameters), shape, revision, scope);
    const result = api.editShape(shape, operations, {}, {
      readModel: name => api.readModel(directory, name, resources, resourceRead), checkpoint,
    });
    return { shape: result, relationships };
  }
  const current = args.part ? shape.part(args.part).shape : shape;
  const result = await api.buildShape(args.source, args.parameters, inside(directory, "build.js"), resources,
    resourceRead, directory, checkpoint, log, current);
  return { shape: args.part ? api.replacePart(shape, args.part, result) : result, relationships };
}

function buildValidation(api, shape, args, scope, revision, featureModel) {
  const checks = api.values(args.checks || [], args.parameters);
  return checks.length ? { checks, ...api.checkShape(shape, checks, scope, revision, featureModel) }
    : { passed: null, checks: [], results: [] };
}

function metricComparison(base, target) {
  const before = base.featureModel?.values ?? {}, after = target.featureModel?.values ?? {};
  const definitions = state => new Map(state.featureModel?.features.map(({ id, name, command, inputs, overrides, suppressed }) =>
    [id, { name, command, inputs, overrides: overrides ?? [], suppressed }]));
  const previous = definitions(base), next = definitions(target);
  const features = [...new Set([...previous.keys(), ...next.keys()])].filter(id =>
    !isDeepStrictEqual(previous.get(id), next.get(id))).map(id => ({
      id, name: (next.get(id) ?? previous.get(id)).name,
      change: !previous.has(id) ? "added" : !next.has(id) ? "removed" : "modified",
    }));
  const parameters = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(id => before[id] !== after[id]).map(id => ({ id, before: before[id], after: after[id] }));
  const parts = changedMetrics(base.parts, target.parts);
  return { mode: "metrics", lengthUnit: "mm", volumeUnit: "mm3", before: base.metrics, after: target.metrics, parameters, features, parts };
}

function requirePassedChecks(validation) {
  if (validation.passed === false)
    throw Object.assign(localizedError("尺寸检查未通过，当前版本未被覆盖", "dimensional checks failed; saved revision retained"), { validation });
}

function revisionActor(root, entry) {
  if (entry.actor) return entry.actor;
  try {
    const { tool } = readJson(join(inside(root, entry.folder), "operations.json"));
    return tool === "cad_apply_panel" ? "user"
      : ["cad_build", "cad_edit", "cad_import", "cad_set_geometry_id_format", "cad_edit_relationships"].includes(tool) ? "agent" : null;
  } catch { return null; }
}
export class KernelRequired extends Error {
  constructor() {
    super("此操作需要独立建模进程 / isolated kernel process required");
    this.code = "KERNEL_REQUIRED";
  }
}
export class Conflict extends Error {
  constructor(zh = "设计已更新，请重新读取当前版本后再修改", en = "The design has changed. Reload the current revision before editing.") {
    super(zh);
    this.localized = { zh, en };
    this.status = 409;
  }
}
function expectWorkspace(current, requested) {
  if (current !== requested)
    throw Object.assign(new Conflict("工作空间已切换，请在原工作空间重试", "The workspace changed. Retry in the original workspace."),
      { code: "WORKSPACE_CONFLICT" });
}
function modelPath(root, name) {
  if (
    typeof name !== "string" ||
    isAbsolute(name) ||
    !name.endsWith(".smp") ||
    name.split(/[/\\]/).some((part) => part.startsWith("."))
  )
    throw localizedError("模型文件必须是工作目录内的 SMP 文件", "Choose an SMP model file within the working directory");
  return inside(root, name);
}
function paths(root, name, state) {
  const solid = modelPath(root, name);
  return [state?.geometryType === "mesh" ? inside(root, stem(name) + ".mesh.stl") : solid, `${stem(solid)}.state.json`];
}

function switchOutput(changes, root, name, previous, next) {
  const [source] = paths(root, name, previous), [target] = paths(root, name, next);
  if (source === target) return;
  if (fs.existsSync(target)) throw new Conflict("目标文件已存在", "The target file already exists");
  if (previous) changes.set(source, null);
}
function availableDirectory(root, title, current) {
  let name = cleanName(title).slice(0, 80);
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name))
    name = `_${name}`;
  let target = inside(root, name),
    number = 2;
  const same = path => process.platform === "win32" ? path.toLowerCase() === current?.toLowerCase() : path === current;
  while (fs.existsSync(target) && !same(target)) target = inside(root, `${name}-${number++}`);
  return target;
}
function entries(root) {
  return fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      if (entry.isSymbolicLink()) throw localizedError("任务目录无法安全迁移", "The design folder cannot be safely moved");
      return { path, directory: entry.isDirectory() };
    });
}
const viewState = (model, contextId) => contextId ? model?.views?.[contextId] : model;

function rebuildViews(model, previous, next) {
  for (const context of [model, ...Object.values(model.views ?? {})]) {
    context.view = next ? rebuiltView(previous, next, context.view) : undefined;
    context.viewVersion = id();
  }
}

const metadataWrites = new Set(["create", "open_design", "close_design", "select_model", "set_context", "bind", "select_session",
  "message", "attach", "rename", "fork_project", "undo", "redo", "restore"]);

export class Store {
  constructor(root, { write = atomicWrite, allowKernel = true, onRun } = {}) {
    this.onRun = onRun;
    this.root = resolve(root);
    this.write = write;
    this.kernel = () => {
      if (!allowKernel) throw new KernelRequired();
      return kernel();
    };
    fs.mkdirSync(this.root, { recursive: true });
    this.registry = join(this.root, "designs.json");
    this.journal = join(this.root, "pending-files.json");
    if (fs.existsSync(this.journal) || !fs.existsSync(this.registry)) this.exclusive(() => {
      if (!fs.existsSync(this.registry)) this.write(this.registry, jsonBytes({ version: 1, paths: [] }));
    });
  }
  exclusive(action) {
    if (this.locked) return action();
    const lock = new DatabaseSync(join(this.root, "storage.sqlite"), { timeout: 15000 });
    try {
      lock.exec("BEGIN IMMEDIATE");
      this.locked = true;
      this.recover();
      return action();
    } finally {
      this.locked = false;
      lock.close();
    }
  }
  designFile(root) { return join(root, ".cad-design.json"); }
  workspaceBytes(data) { return jsonBytes(Object.values(data.projects)[0]); }
  recover() {
    if (!fs.existsSync(this.journal)) return;
    const pending = readJson(this.journal);
    if (pending.phase !== "committed") {
      for (const move of pending.moves.toReversed())
        if (fs.existsSync(move.to) && (!fs.existsSync(move.from) ||
          (process.platform === "win32" && move.from !== move.to && move.from.toLowerCase() === move.to.toLowerCase())))
          fs.renameSync(move.to, move.from);
      for (const item of pending.files.reverse())
        atomicWrite(
          item.rollbackPath,
          item.before === null ? null : Buffer.from(item.before, "base64"),
        );
    }
    fs.unlinkSync(this.journal);
  }
  commit(changes, moves = []) {
    if (!this.locked) return this.exclusive(() => this.commit(changes, moves));
    const pending = {
      phase: "prepared",
      moves,
      files: [...changes].map(([path]) => {
        const move = moves.find(move => { const rel = relative(move.to, path); return rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel); });
        const rollbackPath = move ? join(move.from, relative(move.to, path)) : path;
        return { path, rollbackPath, before: fileBytes(rollbackPath)?.toString("base64") ?? null };
      }),
    };
    this.write(this.journal, jsonBytes(pending));
    try {
      for (const move of moves) fs.renameSync(move.from, move.to);
      for (const [path, bytes] of changes) this.write(path, bytes);
      pending.phase = "committed";
      this.write(this.journal, jsonBytes(pending));
    } catch (error) {
      this.recover();
      throw error;
    }
    fs.unlinkSync(this.journal);
  }
  registered() {
    if (!this.locked && fs.existsSync(this.journal)) return this.exclusive(() => this.registered());
    return readJson(this.registry).paths.map((p) => resolve(p));
  }
  readWorkspace(root) {
    const task = readJson(this.designFile(root));
    if (task.version !== 2 || !task.id || !task.models || !Array.isArray(task.sessions))
      throw localizedError("设计元数据无效", "invalid design metadata");
    return { id: task.id, updated: task.updated, projects: { [task.id]: task } };
  }
  workspaces() {
    return this.registered().flatMap(root => {
      try { return [[root, this.readWorkspace(root)]]; }
      catch { return []; }
    });
  }
  locate(key) {
    for (const [root, data] of this.workspaces())
      if (Object.hasOwn(data.projects, key)) return [root, data, data.projects[key]];
    throw localizedError("设计任务不存在", "Design not found");
  }
  row(root, task) {
    const model = task.models[task.modelFile] || {};
    return { id: task.id, title: task.title, activeSessionId: task.activeSessionId, sessions: task.sessions,
      head: model.head || 0, created: task.created, updated: Math.max(task.updated, model.updated || 0),
      directory: root, modelFile: task.modelFile, has_messages: Boolean(task.started) };
  }
  saveWorkspace(root, data) { this.write(this.designFile(root), this.workspaceBytes(data)); }
  managedDirectory(title) {
    const parent = join(this.root, "designs");
    fs.mkdirSync(parent, { recursive: true });
    const target = availableDirectory(parent, title || "未命名设计");
    fs.mkdirSync(target);
    return target;
  }
  openDesign(path, title) {
    if (typeof path !== "string" || !isAbsolute(path)) throw localizedError("请选择设计工作文件夹", "choose a design workspace folder");
    const root = fs.realpathSync(path);
    if (!fs.statSync(root).isDirectory()) throw localizedError("设计工作文件夹不存在", "design workspace folder does not exist");
    const known = this.registered(), file = this.designFile(root), hasMetadata = fs.existsSync(file);
    if (known.includes(root) && hasMetadata) return this.project(Object.values(this.readWorkspace(root).projects)[0].id);
    const time = now();
    const task = hasMetadata ? Object.values(this.readWorkspace(root).projects)[0] : {
      version: 2, id: id(), title: title || basename(root), created: time, updated: time,
      models: {}, modelFile: "model.smp", sessions: [], activeSessionId: null, started: false, attachments: [],
    };
    if (this.workspaces().some(([, other]) => other.id === task.id)) {
      task.id = id(); task.sessions = []; task.activeSessionId = null;
      delete task.agentModels;
      for (const model of Object.values(task.models)) delete model.views;
    }
    this.commit(new Map([[file, jsonBytes(task)],
      [this.registry, jsonBytes({ version: 1, paths: [root, ...known.filter(path => path !== root)] })]]));
    return this.project(task.id);
  }
  snapshot(key, revision, modelFile) {
    const [root, , task] = this.locate(key),
      model = task.models[modelFile || task.modelFile] || {},
      number = revision === undefined ? model.head || 0 : Number(revision);
    if (!number) return null;
    const entry = (model.revisions || []).find(
      (item) => item.revision === number,
    );
    if (!entry) throw localizedError("版本不存在", "Version not found");
    const folder = inside(root, entry.folder);
    return { folder, state: readModelState(join(folder, "state.json")) };
  }
  project(key, modelFile, contextId) {
    if (!this.locked) return this.exclusive(() => this.project(key, modelFile, contextId));
    const [root, , storedTask] = this.locate(key),
      task =
        modelFile === undefined
          ? storedTask
          : {
              ...storedTask,
              modelFile: portable(
                relative(
                  root,
                  modelPath(root, modelFile),
                ),
              ),
            },
      result = this.row(root, task),
      directory = result.directory,
      saved = this.snapshot(key, undefined, task.modelFile),
      state = saved?.state || null;
    const working = paths(directory, task.modelFile, state);
    result.workspaceDirectory = directory;
    result.selectedModelFile = storedTask.modelFile;
    result.workspace = task.models[task.modelFile]?.workspace ?? null;
    result.models = Object.entries(task.models).map(([modelFile, model]) => ({ modelFile, head: model.head, workspace: model.workspace ?? null }));
    result.modelVersion = working.map(path => hashFile(path) || "missing").join(":");
    result.workingTreeChanged = Boolean(saved && working.some((path, index) =>
      hashFile(path) !== hashFile(join(saved.folder, [geometryFile(saved.state), "state.json"][index]))));
    if (state) {
      state.geometryScope = createHash("sha256").update(`${key}\0${task.modelFile}`).digest("hex").slice(0, 24);
    }
    const model = task.models[task.modelFile];
    result.reports = model?.reports ?? [];
    result.handoffs = model?.handoffs ?? [];
    if (state && !state.review) {
      const parent = state.parent;
      state.review = reviewChanges(parent ? this.snapshot(key, parent, task.modelFile)?.state : null, state);
    }
    const view = viewState(model, contextId);
    result.context = designContext(state, view?.view);
    result.viewVersion = view?.viewVersion ?? null;
    result.canUndo = !!result.head;
    result.canRedo = !!model?.redo?.length;
    result.design = state;
    const panel = savedPanel(saved);
    if (state?.featureModel) result.dimensionFields = dimensionFields(state.featureModel.parameters, state.featureModel.features);
    result.parameterPanel = panel && panelView(panel, result.head, result.dimensionFields);
    result.parameterPanelRecipes = supportedPanelRecipes(state);
    result.revisions = [
      ...(task.models[task.modelFile]?.revisions || []),
    ].map(entry => ({ ...entry, actor: revisionActor(directory, entry) })).sort((a, b) => b.revision - a.revision);
    result.attachments = (task.attachments || []).map(
      ({ path, ...entry }) => entry,
    );
    result.referenceFiles = ["resources", "references"].flatMap(folder => {
      const directoryPath = join(directory, folder);
      return fs.existsSync(directoryPath) ? fs.readdirSync(directoryPath, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => ({ path: portable(relative(directory, join(entry.parentPath, entry.name))),
          bytes: fs.statSync(join(entry.parentPath, entry.name)).size })) : [];
    });
    return result;
  }
  expect(head, args) {
    if (args.expectedRevision !== head)
      throw Object.assign(new Conflict(), { code: "REVISION_CONFLICT",
        details: { expectedRevision: args.expectedRevision, actualRevision: head } });
  }
  async shape(saved) {
    return (await this.kernel()).readShape(
      fs.readFileSync(join(saved.folder, geometryFile(saved.state))),
      geometryFile(saved.state), saved.state.parts, saved.state.entities,
    );
  }
  featureContext(key, modelFile, base, materials) {
    return { base, materials, snapshot: (revision, source) => this.snapshot(key, revision, source ?? modelFile) };
  }
  prepareInputs(directory, modelFile, state) {
    return new Map(
      paths(directory, modelFile, state).map((path) => [path, fileBytes(path)]),
    );
  }
  publish(key, modelFile, state, binary, summary, expected, inputs, materials, options) {
    const previewBytes = options.previewBytes ?? encodePreview(state.preview);
    return this.exclusive(() => {
      this.record(key, modelFile, state, binary, summary, expected, inputs, materials, { ...options, previewBytes });
      return this.project(key, modelFile, options.contextId);
    });
  }
  record(
    key,
    modelFile,
    state,
    binary,
    summary,
    expected,
    inputs,
    materials = new Map(),
    {
      selectModel = true,
      extraFiles = new Map(),
      writeWorkingFiles = true,
      previewBytes,
      actor = "agent",
      processRunId, workspace, source,
    } = {},
  ) {
    const [root, data, task] = this.locate(key),
      directory = root;
    if (actor === "user") expectWorkspace(task.modelFile, source?.inputModel ?? modelFile);
    const model = task.models[modelFile] || { head: 0, revisions: [] };
    this.expect(model.head, { expectedRevision: expected });
    if (inputs)
      for (const [path, bytes] of inputs)
        if (!equalBytes(fileBytes(path), bytes)) throw new Conflict();
    if (materials.has("panel.json") && !source && processRunId) {
      const current = this.snapshot(key, expected, modelFile);
      this.expectPanel(savedPanel(current), JSON.parse(materials.get("panel.json")).id);
    }
    const revision = nextRevision(model),
      time = now(),
      history = inside(directory, `.cad-history/${portable(stem(modelFile))}`);
    let folder = join(history, `v${String(revision).padStart(4, "0")}`),
      suffix = 2;
    while (fs.existsSync(folder))
      folder = join(
        history,
        `v${String(revision).padStart(4, "0")}-${suffix++}`,
      );
    if (state.featureModel) requireDimensions(dimensionFields(state.featureModel.parameters, state.featureModel.features), state.featureModel.values);
    const previous = expected ? this.snapshot(key, expected, modelFile).state : null;
    if (source || !processRunId || state.review?.baseRevision !== expected)
      state.review = reviewChanges(previous, state);
    rebuildViews(model, previous, state);
    if (materials.has("panel.json")) {
      const panel = JSON.parse(materials.get("panel.json"));
      const metadataEdit = materials.has("operations.json") && JSON.parse(materials.get("operations.json")).tool === "cad_execute";
      if (panel.featureOperations && (source || metadataEdit || panel.baseRevision === null))
        materials.set("panel.json", jsonBytes({ ...panel, baseRevision: revision }));
    }
    if (workspace) model.workspace = workspace;
    model.head = revision;
    model.redo = [];
    model.updated = time;
    model.revisions.push({
      revision,
      actor, source,
      ...(processRunId ? { processRunId } : {}),
      parent: expected || null,
      folder: portable(relative(directory, folder)),
      summary: String(summary || "更新设计").slice(0, 200),
      created: time,
    });
    task.models[modelFile] = model;
    if (selectModel) task.modelFile = modelFile;
    task.started = true;
    task.updated = data.updated = time;
    state.revision = revision;
    state.parent = expected || null;
    state.modelFile = modelFile;
    const preview = previewBytes;
    state.preview = {
      ...previewInfo(preview),
      digest: createHash("sha256").update(preview).digest("hex"),
    };
    const [solid, metadata] = paths(directory, modelFile, state),
      changes = new Map([
        [join(folder, "preview.bin"), preview],
        [join(folder, geometryFile(state)), binary],
        [join(folder, "state.json"), jsonBytes(state)],
      ]);
    if (writeWorkingFiles) {
      switchOutput(changes, directory, modelFile, expected ? this.snapshot(key, expected, modelFile).state : null, state);
      changes.set(solid, binary);
      changes.set(metadata, jsonBytes(state));
    } else if (equalBytes(fileBytes(metadata), jsonBytes(this.snapshot(key, expected, modelFile).state))) {
      changes.set(metadata, jsonBytes(state));
    }
    for (const [name, bytes] of materials) changes.set(inside(folder, name), bytes);
    changes.set(this.designFile(root), this.workspaceBytes(data));
    for (const [path, bytes] of extraFiles) changes.set(path, bytes);
    if (processRunId && !source && state.featureModel?.features.some(f => f.external?.nativeAsset) && materials.has("operations.json"))
      stageWriteBack(directory, changes, materials, inputs, state.featureModel);
    this.commit(changes);
    return revision;
  }
  async publishPanel(key, args) {
    const project = this.project(key, args.modelFile, args.contextId);
    this.expect(project.head, args);
    if (project.workingTreeChanged) throw new Conflict();
    const saved = this.snapshot(key, project.head, project.modelFile);
    if (!saved) throw localizedError("请先完成建模", "Build a model first");
    const definition = definePanel(args.panel);
    const names = ["panel.json", "panel/" + geometryFile(saved.state), "panel/state.json"];
    const publish = changes => this.exclusive(() => {
      const current = this.project(key, project.modelFile);
      this.expect(current.head, args);
      if (current.workingTreeChanged) throw new Conflict();
      if (current.parameterPanel || project.parameterPanel) this.expectPanel(current.parameterPanel, project.parameterPanel?.id ?? null);
      this.commit(changes);
    });
    if (!definition) {
      publish(new Map(names.map(name => [join(saved.folder, name), null])));
      return { modelFile: project.modelFile, head: project.head, parameterPanel: null };
    }
    const recipeKind = panelRecipeKind(definition);
    if (!project.parameterPanelRecipes.includes(recipeKind))
      throw Object.assign(localizedError(`当前模型支持的参数面板配方为 ${project.parameterPanelRecipes.join(", ")}`,
        `This model supports these parameter panel recipes: ${project.parameterPanelRecipes.join(", ")}`), {
        code: "PANEL_RECIPE_UNSUPPORTED", details: { requestedRecipe: recipeKind, parameterPanelRecipes: project.parameterPanelRecipes },
      });
    const panel = { ...definition, id: id(), baseRevision: project.head,
      baseScope: (await this.kernel()).modelScope(key, project.modelFile) };
    const materials = new Map([
      ["panel.json", jsonBytes(panel)],
      ["panel/" + geometryFile(saved.state), fs.readFileSync(join(saved.folder, geometryFile(saved.state)))],
      ["panel/state.json", jsonBytes(saved.state)],
    ]);
    const trial = await this.build(key, { modelFile: project.modelFile, expectedRevision: project.head,
      ...this.panelRecipe(panel), parameters: panel.values, commit: false, summary: panel.title.zh },
      Boolean(panel.operations), { base: saved, scope: panel.baseScope, materials });
    const api = await this.kernel();
    const journal = new ProcessJournal(project.directory, project.modelFile);
    const candidate = journal.candidate(trial.runId);
    try {
      journal.finish(candidate.run, "validating");
      const original = await this.shape(saved), result = await this.shape(candidate);
      try {
        api.requireNames(result);

        const tolerance = Math.max(1, saved.state.metrics.volume) * 1e-8;
        const relationshipsChanged = panel.relationshipOperations &&
          !isDeepStrictEqual(saved.state.relationships ?? [], candidate.state.relationships ?? []);
        const featuresChanged = panel.featureOperations &&
          !isDeepStrictEqual({ ...saved.state.featureModel, objects: designObjects(saved.state) }, candidate.state.featureModel);
        const sameGraph = panel.featureOperations && !featuresChanged &&
          ["sizeX", "sizeY", "sizeZ", "volume", "solidCount", "faceCount"].every(k =>
            Math.abs(saved.state.metrics[k] - candidate.state.metrics[k]) <= Math.max(1, saved.state.metrics[k]) * 1e-8);
        const difference = !sameGraph && saved.state.metrics.solidCount ? api.compareShapes(original, result) : {};
        if (trial.validation.passed === false || relationshipsChanged || featuresChanged ||
            [difference.added, difference.removed].some(region => region && region.metrics.volume > tolerance))
          throw Object.assign(localizedError("面板初始值未保持当前模型或尺寸检查失败", "Panel defaults must preserve the current geometry and model parameters and pass dimensional checks"), { validation: trial.validation });
      } finally { for (const item of [original, result].flat()) item.dispose(); }
      publish(new Map([...materials].map(([name, bytes]) => [join(saved.folder, name), bytes]).concat([
        [journal.manifest(candidate.run.id), jsonBytes({ ...candidate.run, phase: "done", updated: now() })],
      ])));
      return { modelFile: project.modelFile, head: project.head, parameterPanel: panelView(panel, project.head, project.dimensionFields) };
    } catch (error) {
      try { journal.finish(candidate.run, "error", { error: error.localized || String(error.message || error), ...(error.validation ? { validation: error.validation } : {}) }); }
      catch (storageError) { appendErrorDetail(error, "过程记录保存失败", "Process log save failed", `: ${storageError.message}`); }
      throw error;
    }
  }
  panelRecipe(panel) {
    return { operations: panel.operations, relationshipOperations: panel.relationshipOperations,
      featureOperations: panel.featureOperations, source: panel.source, part: panel.part, checks: panel.checks };
  }
  readPanel(key, args) {
    if (!this.locked) return this.exclusive(() => this.readPanel(key, args));
    const project = this.project(key, args.modelFile, args.contextId);
    this.expect(project.head, args);
    const saved = this.snapshot(key, project.head, project.modelFile);
    return { project, saved, panel: savedPanel(saved) };
  }
  expectPanel(panel, panelId) {
    if (!panel || panel.id !== panelId)
      throw Object.assign(new Conflict("参数面板已更新", "The parameter panel has changed"), {
        code: "PANEL_CONFLICT", details: { expectedPanelId: panelId, actualPanelId: panel?.id ?? null },
      });
  }
  expectCandidatePanel(key, args, run, materials) {
    if (run.purpose !== "panel_apply") return;
    const { panel } = this.readPanel(key, args);
    this.expectPanel(panel, JSON.parse(materials.get("panel.json")).id);
  }
  async adjustPanel(key, args, method) {
    const { project, saved, panel } = this.readPanel(key, args);
    this.expectPanel(panel, args.panelId);
    const values = panelValues(panel, args.values);
    if (project.workingTreeChanged) throw new Conflict();
    const native = nativePanelChanges(project, args.nativeValues);
    const repairs = args.repairs ?? [];
    if (args.repairs !== undefined) {
      if (!panel.featureOperations) throw localizedError("该面板没有特征操作", "Panel has no feature operations");
      validate(repairs, repairsSchema, "repairs");
    }
    if (method === "apply_panel" && !native.length && !repairs.length && isDeepStrictEqual(values, panel.values)) return { ...project, committed: false };
    const base = panel.featureOperations ? this.snapshot(key, panel.baseRevision, project.modelFile)
      : { folder: join(saved.folder, "panel"), state: readModelState(join(saved.folder, "panel/state.json")) };
    const recipe = { ...this.panelRecipe(panel), parameters: values };
    if (native.length || repairs.length) recipe.featureOperations = [...panel.featureOperations,
      ...native.map(change => ({ op: "set_parameter", id: change.key, value: change.to })), ...repairs];
    const edit = Boolean(panel.operations);
    const changes = [...panelChanges(panel, panel.values, values), ...native];
    if (method === "preview_panel") {
      const api = await this.kernel(), scope = api.modelScope(key, project.modelFile);
      let { shape, scene, featureModel, featureChanges, objects } = await evaluateRecipe(api, recipe, { directory: project.directory, shape: await this.shape(base),
        relationships: base.state.relationships ?? [],
        featureContext: { ...this.featureContext(key, project.modelFile, base, undefined),
          scene: args.scene && panel.featureOperations ? project.context : undefined },
        edit, revision: base.state.revision, scope: panel.baseScope || scope });
      if (!panel.featureOperations) {
        api.requireSolidShape(shape);
        const { directProperties } = await import("./engineering.js");
        shape = directProperties(shape, designObjects(saved.state), true);
      }
      const parts = api.partInfo(shape);
      const metrics = shape.solids?.().length ? api.solidMetrics(shape) : undefined;
      const validation = buildValidation(api, shape, { ...recipe, parameters: { ...featureModel?.values, ...values } }, scope, project.head, featureModel);
      const review = reviewChanges(saved.state, { parts, featureModel, metrics }, featureChanges, changes);
      const inspection = inspectDesign(api, shape, saved.state, [], featureModel, scope, project.head);
      const drawings = api.updateDrawings(shape, saved.state, [], featureModel, objects);
      if (scene) return { parts, preview: scene.preview, ranges: scene.ranges, values: featureModel.values, review, validation, inspection, drawings };
      const mesh = api.previewShape(shape, { interactive: args.interactive === true });
      return { parts, preview: Buffer.from(encodePreview(mesh)).toString("base64"), review, validation, inspection, drawings };
    }
    const materials = new Map([
      ["panel.json", jsonBytes({ ...panel, values, ...(native.length || repairs.length ? { baseRevision: null } : {}) })],
      ...[geometryFile(base.state), "state.json"].map(name => [`panel/${name}`, fs.readFileSync(join(base.folder, name))]),
    ]);
    const language = args.language === "en" ? "en" : "zh";
    return this.build(key, { modelFile: project.modelFile, expectedRevision: project.head,
      ...recipe, contextId: args.contextId, summary: args.summary || panelChangeSummary(changes, language) || panel.title[language],
      preserveSelection: true, fromWorkbench: args.fromWorkbench, commit: method === "apply_panel" },
      edit, { base, scope: panel.baseScope, materials, panelId: panel.id, changes });
  }
  async build(key, args, edit = false, panelExecution) {
    const [root, , task] = this.locate(key);
    const directory = root;
    const modelFile = portable(relative(directory, modelPath(directory, args.modelFile || task.modelFile)));
    const head = task.models[modelFile]?.head || 0;
    this.expect(head, args);
    const saved = this.snapshot(key, undefined, modelFile);
    const journal = new ProcessJournal(directory, modelFile);
    const run = journal.begin(modelFile, head, nextRevision(task.models[modelFile]), args.summary, saved ? saved.state.geometryIds : defaultIdFormats,
      { actor: args.fromWorkbench ? "user" : "agent", purpose: panelExecution?.panelId ? "panel_apply" : panelExecution ? "panel_validation" : "modeling",
        inputRevision: panelExecution?.base?.state.revision ?? args.baseRevision ?? head, changes: panelExecution?.changes });
    this.onRun?.(run);
    try {
      const result = await this.executeBuild(key, args, edit, journal, run, saved, panelExecution);
      return result;
    } catch (error) {
      error.phase ||= run.phase;
      error.runId = run.id;
      error.diagnostics = { logs: run.logs || [], checkpoints: run.steps.map(step => step.label).filter(Boolean),
        modelFile, baseRevision: head, code: error.code, details: error.details };
      try { journal.finish(run, "error", { error: error.localized || String(error.message || error), diagnostics: error.diagnostics, ...(error.validation ? { validation: error.validation } : {}) }); }
      catch (storageError) {
        appendErrorDetail(error, "过程记录保存失败", "Process log save failed", `: ${storageError.message}`);
      }
      throw error;
    }
  }
  async executeBuild(key, args, edit, journal, run, saved, panelExecution) {
    const [directory, , task] = this.locate(key);
    const modelFile = portable(relative(directory, modelPath(directory, args.modelFile || task.modelFile)));
    const head = task.models[modelFile]?.head || 0;
    this.expect(head, args);
    if (saved && !args.file && this.project(key, modelFile, args.contextId).workingTreeChanged)
      throw new Conflict("模型工作文件已修改，请先导入或保存修改", "Import or save the modified model working files first.");
    const api = await this.kernel(), inputs = this.prepareInputs(directory, modelFile, saved?.state);
    const parameters = args.parameters ?? {};
    if (!parameters || typeof parameters !== "object" || Array.isArray(parameters))
      throw localizedError("parameters 必须是 JSON 对象", "parameters must be a JSON object");
    jsonBytes(parameters);
    const recipe = { ...args, parameters };
    const base = panelExecution?.base || (args.baseModelFile ? this.snapshot(key, args.baseRevision, args.baseModelFile) : saved);
    const relationshipEdit = args.relationshipOperations !== undefined;
    const featureEdit = args.featureOperations !== undefined;
    if (base?.state.featureModel && !featureEdit && !args.file && !args.baseModelFile)
      throw localizedError("请通过 cad_execute 修改参数化零件", "Use cad_execute to edit a parametric part");
    const materials = new Map(panelExecution?.materials);
    if (saved && !panelExecution && preservesPanel(args.featureOperations, saved.state.featureModel) && savedPanel(saved)) {
      for (const name of ["panel.json", "panel/state.json", "panel/" + geometryFile(saved.state)])
        materials.set(name, fs.readFileSync(join(saved.folder, name)));
    }
    const operation = { tool: panelExecution?.panelId ? "cad_apply_panel" : relationshipEdit ? "cad_edit_relationships"
      : featureEdit ? "cad_execute" : args.file ? "cad_import" : edit ? "cad_edit" : "cad_build", kernel: api.kernelName,
      inputModel: args.baseModelFile || modelFile, inputRevision: base?.state.revision || 0,
      ...(panelExecution?.panelId ? { panelId: panelExecution.panelId, parameters, changes: panelExecution.changes } : {}),
      ...(args.part ? { part: args.part } : {}),
      ...(edit ? { operations: args.operations, ...(args.parameters !== undefined ? { parameters } : {}) } : {}),
      ...(relationshipEdit ? { operations: args.relationshipOperations } : {}),
      ...(featureEdit ? { operations: args.featureOperations } : {}),
      ...(args.file ? { file: args.file, ...(args.metadataFile ? { metadataFile: args.metadataFile } : {}) } : {}),
      ...(args.checks && !featureEdit ? { checks: api.values(args.checks, parameters) } : {}) };
    run.inputModel = operation.inputModel;
    run.inputRevision = operation.inputRevision;
    journal.save(run);
    materials.set("operations.json", jsonBytes(operation));
    if (!edit && !args.file && !relationshipEdit && !featureEdit) {
      if (typeof args.source !== "string" || !args.source.trim() || args.source.length > 2 * 1024 * 1024)
        throw localizedError("请提供定义 build(parameters, cad) 的建模源码", "Provide source defining build(parameters, cad)");
      materials.set("build/source.js", Buffer.from(args.source));
      if (args.parameters !== undefined) materials.set("build/parameters.json", jsonBytes(parameters));
      if (base) {
        materials.set("build/base.smp", fs.readFileSync(join(base.folder, "model.smp")));
        materials.set("build/base.state.json", jsonBytes(base.state));
      }
    }
    journal.saveMaterials(run, materials);
    const resourceRead = (name, bytes) => {
      const path = inside(directory, name);
      if (!inputs.has(path)) inputs.set(path, bytes);
      const nameInArchive = `${operation.tool === "cad_build" ? "build/" : ""}inputs/${portable(relative(directory, path))}`;
      if (materials.has(nameInArchive)) return;
      materials.set(nameInArchive, bytes);
      journal.saveMaterials(run, new Map([[nameInArchive, bytes]]));
    };
    for (const name of args.inputs || []) resourceRead(name, fs.readFileSync(inside(directory, name)));
    const checkpoint = run.purpose === "modeling" ? (part, label, operation) => {
      const visible = args.part && !edit ? api.replacePart(shape, args.part, part) : part;
      journal.capture(run, api.describeShape(visible), label, operation);
      return part;
    } : undefined;
    const baseShape = base ? await this.shape(base) : null;
    let properties;
    let shape = baseShape, relationships = base?.state.relationships ?? [], metadata, featureModel, featureChanges, objects;
    if (args.file) {
      const bytes = fs.readFileSync(inside(directory, args.file));
      resourceRead(args.file, bytes);
      if (args.metadataFile) {
        const bytes = fs.readFileSync(inside(directory, args.metadataFile));
        resourceRead(args.metadataFile, bytes);
        metadata = JSON.parse(bytes);
      }
      shape = api.readShape(bytes, args.file, metadata?.parts, metadata?.entities);
      if (metadata?.geometryIds) run.geometryIds = metadata.geometryIds;
    } else {
      ({ shape, relationships, featureModel, featureChanges, properties, objects } = await evaluateRecipe(api, recipe, {
        directory, shape, relationships, edit, revision: base?.state.revision || 0,
        featureContext: { ...this.featureContext(key, modelFile, base, materials) },
        scope: panelExecution?.scope || api.modelScope(key, args.baseModelFile || modelFile),
        resourceRead, checkpoint, log: (...args) => journal.log(run, format(...args)),
      }));
    }
    if (featureModel) {
      recipe.parameters = { ...featureModel.values, ...parameters };
      if (args.checks) operation.checks = api.values(args.checks, recipe.parameters);
      materials.set("operations.json", jsonBytes(operation));
      journal.saveMaterials(run, materials);
    }
    if (!featureModel) {
      const previous = args.file ? metadata : panelExecution ? saved.state : base?.state;
      properties ??= previous?.properties;
      if (panelExecution || args.source && !args.part && previous?.parts?.some(part => part.properties)) {
        const { directProperties } = await import("./engineering.js");
        shape = directProperties(shape, designObjects(previous), Boolean(panelExecution));
      }
    }
    if (metadata?.relationships !== undefined) {
      const { importRelationships } = await relationshipKernel();
      relationships = importRelationships(shape, metadata.relationships);
    } else if (!relationshipEdit && relationships.length) {
      const { reconcileRelationships } = await relationshipKernel();
      relationships = reconcileRelationships(baseShape, shape, relationships);
    }
    const state = { ...api.describeShape(shape, !!featureModel), formatVersion: 2, unit: "mm", geometryIds: run.geometryIds,
      ...(featureModel ? { featureModel } : {}),
      ...(relationships.length ? { relationships } : {}) };
    if (properties && !state.parts && Object.keys(properties).length) {
      state.properties = { ...properties };
      if (properties.name && state.entities?.length === 1) state.properties.name = state.entities[0].name;
    }
    if (args.commit !== false) api.requireNames(shape);
    journal.capture(run, state, "", run.purpose === "panel_apply" ? "panel_apply" : "result");
    journal.finish(run, "validating");
    const scope = api.modelScope(key, args.commit === false ? `${modelFile}@${run.id}` : modelFile);
    state.validation = buildValidation(api, shape, recipe, scope, run.candidateRevision, featureModel);
    state.inspection = inspectDesign(api, shape, (panelExecution ? saved : base)?.state, args.featureOperations,
      featureModel, scope, run.candidateRevision);
    state.drawings = api.updateDrawings(shape, (panelExecution ? saved : base)?.state, args.featureOperations, featureModel, objects);
    run.validation = state.validation;
    state.review = reviewChanges(saved?.state, state, featureChanges, panelExecution?.changes);
    const diagnostics = { logs: run.logs || [], checkpoints: run.steps.map(step => step.label).filter(Boolean),
      ...(featureChanges ? { featureChanges } : {}) };
    if (args.commit === false) {
      journal.saveCandidate(run, state, api.saveShape(shape), inputs);
      return { modelFile, head, committed: false, runId: run.id, metrics: state.metrics,
        validation: state.validation, diagnostics, review: state.review, inspection: state.inspection, drawings: state.drawings,
        ...(relationshipEdit || relationships.length ? { relationships } : {}) };
    }
    requirePassedChecks(state.validation);
    const finishedRun = { ...run, phase: "done", committedRevision: run.candidateRevision, updated: now() };
    const project = this.publish(key, modelFile, state, api.saveShape(shape), args.summary, head, inputs, new Map([...materials, ...journal.archive(finishedRun)]), {
      contextId: args.contextId, actor: run.actor, processRunId: run.id, selectModel: !args.preserveSelection, extraFiles: new Map([[journal.manifest(run.id), jsonBytes(finishedRun)]]),
    });
    return { ...project, committed: true, diagnostics };
  }
  async commitCandidate(key, args) {
    const [root, , task] = this.locate(key), directory = root;
    const journal = new ProcessJournal(directory, args.modelFile);
    const candidate = this.exclusive(() => {
      const snapshot = journal.candidate(args.runId);
      this.onRun?.(snapshot.run, true);
      atomicWrite(journal.index, jsonBytes({ id: snapshot.run.id }));
      journal.finish(snapshot.run, "validating");
      return snapshot;
    });
    const { run, state, folder, inputs, materials } = candidate;
    const model = task.models[args.modelFile];
    let published = false;
    try {
      this.expect(model?.head || 0, args);
      this.expect(run.baseRevision, args);
      this.expectCandidatePanel(key, args, run, materials);
      const api = await this.kernel();
      const checks = [...new Map([...(state.validation?.checks || []), ...(args.checks || [])]
        .map(check => [JSON.stringify(check), check])).values()];
      const shape = await this.shape(candidate);
      api.requireNames(shape);
      state.validation = checks.length ? { checks, ...api.checkShape(
        shape,
        checks, api.modelScope(key, `${args.modelFile}@${run.id}`), run.candidateRevision, state.featureModel,
      ) } : { passed: null, checks: [], results: [] };
      requirePassedChecks(state.validation);
      state.preview = api.previewShape(shape);
      const finished = { ...run, phase: "done", summary: args.summary || run.summary, validation: state.validation,
        publicationError: undefined, publicationValidation: undefined, committedRevision: nextRevision(model), updated: now() };
      const project = this.publish(key, args.modelFile, state, fs.readFileSync(join(folder, geometryFile(state))),
        args.summary || run.summary, run.baseRevision, inputs, new Map([...materials, ...journal.archive(finished)]), {
          contextId: args.contextId, actor: run.actor, processRunId: run.id, selectModel: !args.preserveSelection,
          extraFiles: new Map([[journal.manifest(run.id), jsonBytes(finished)], [journal.index, jsonBytes({ id: run.id })]]),
        });
      published = true;
      return { ...project, committed: true,
        diagnostics: { logs: run.logs || [], checkpoints: run.steps.map(step => step.label).filter(Boolean) } };
    } catch (error) {
      if (!published) {
        try { journal.finish(run, "preview", { publicationError: error.localized || String(error.message || error), publicationValidation: error.validation }); }
        catch (storageError) { appendErrorDetail(error, "保存失败记录未能写入", "Could not record publication failure", `: ${storageError.message}`); }
      }
      throw error;
    }
  }
  async setGeometryIdFormat(key, modelFile, head, args) {
    this.expect(head, args);
    const saved = this.snapshot(key, head, modelFile);
    if (!saved) throw localizedError("请先完成建模", "build a model first");
    if (args.faceFormat === undefined && args.edgeFormat === undefined)
      throw localizedError("请提供面或边的编号格式", "supply a face or edge ID format");
    const current = saved.state.geometryIds;
    const geometryIds = { ...current };
    for (const name of ["faceFormat", "edgeFormat"]) {
      if (args[name] === undefined) continue;
      validateIdFormat(args[name]);
      geometryIds[name] = args[name];
    }
    if (isDeepStrictEqual(geometryIds, current)) return { modelFile, head, committed: false, geometryIds };

    const { path } = await this.dispatch("preview_file", { projectId: key, modelFile, revision: head });
    const state = this.snapshot(key, head, modelFile).state;
    state.geometryIds = geometryIds;
    const materials = new Map([["operations.json", jsonBytes({ tool: "cad_set_geometry_id_format", inputModel: modelFile, inputRevision: head, geometryIds })]]);
    const [directory, , task] = this.locate(key), journal = new ProcessJournal(directory, modelFile);
    for (const feature of state.featureModel?.features ?? []) {
      if (feature.asset) materials.set(feature.asset, fs.readFileSync(inside(saved.folder, feature.asset)));
      if (feature.external?.nativeAsset)
        materials.set(feature.external.nativeAsset, externalBytes(saved.folder, feature.external.sha256));
    }
    const run = journal.begin(modelFile, head, nextRevision(task.models[modelFile]), args.summary, geometryIds);
    this.onRun?.(run);
    try {
      const previewBytes = fs.readFileSync(path);
      journal.saveMaterials(run, materials);
      journal.capture(run, { ...state, preview: decodePreview(previewBytes) }, "", "result");
      const finished = { ...run, phase: "done", committedRevision: run.candidateRevision, validation: state.validation, updated: now() };
      const { head: revision } = this.publish(key, modelFile, state, fs.readFileSync(join(saved.folder, geometryFile(saved.state))),
        args.summary, head, undefined, new Map([...materials, ...journal.archive(finished)]), {
          processRunId: run.id, selectModel: false, writeWorkingFiles: false, previewBytes,
          extraFiles: new Map([[journal.manifest(run.id), jsonBytes(finished)]]),
        });
      return { modelFile, head: revision, committed: true, geometryIds };
    } catch (error) {
      try { journal.finish(run, "error", { error: error.localized || String(error.message || error) }); }
      catch (storageError) { appendErrorDetail(error, "过程记录保存失败", "Process log save failed", `: ${storageError.message}`); }
      throw error;
    }
  }
  async export(key, args) {
    const saved = this.snapshot(key, args.revision, args.modelFile);
    if (!saved) throw localizedError("请先完成建模", "Build a model first");
    const state = saved.state, [root, , task] = this.locate(key);
    if (args.format === "svg") {
      if (args.featureId || args.part || args.scope || !args.drawingId)
        throw localizedError("请选择一张关联图纸", "Choose an associated drawing");
      const api = await this.kernel(), shape = await this.shape(saved);
      try {
        const bytes = api.renderDrawing(shape, state, args.drawingId, args.language);
        const sheet = state.drawings.find(s => s.id === args.drawingId);
        const suffix = createHash("sha256").update(sheet.id).digest("hex").slice(0, 8);
        const name = cleanName(task.title) + "-v" + state.revision + "-" + cleanName(sheet.id) + "-" + suffix + ".svg";
        const path = inside(root, `exports/${portable(stem(state.modelFile))}/${name}`);
        this.write(path, bytes);
        return { name, path, report: sheet, mediaType: "image/svg+xml",
          data: bytes.toString("base64"), revision: state.revision, modelFile: state.modelFile };
      } finally { shape.dispose(); }
    }
    if (args.drawingId) throw localizedError("关联图纸请选择 SVG", "Choose SVG for an associated drawing");
    if (args.featureId !== undefined || args.format === "sc") {
      const source = state.featureModel?.features.find(f => f.external && f.id === args.featureId);
      if (!source || args.part || args.scope || !["sc", "step"].includes(args.format) ||
          args.format === "sc" && source.external.format !== "sc")
        throw localizedError("请选择对应的外部特征和文件格式", "Select a matching external feature and file format");
      const hash = args.format === "sc" ? source.external.sha256 : source.external.stepSha256;
      const bytes = externalBytes(saved.folder, hash);
      const name = cleanName(task.title) + "-v" + state.revision + "-" + cleanName(source.id) + "-" + hash.slice(0, 12) + "." + args.format;
      const path = inside(root, `exports/${portable(stem(state.modelFile))}/${name}`);
      this.write(path, bytes);
      return { name, path, report: { source: externalSummary(source), sha256: hash }, mediaType: "application/octet-stream",
        data: bytes.toString("base64"), revision: state.revision, modelFile: state.modelFile };
    }
    const parts = deliveryParts(state), member = args.part && state.parts?.find(p => p.id === args.part);
    if (args.part && !member) throw localizedError("零件不存在", "Unknown part", ": " + args.part);
    const manufacture = ["step", "stl"].includes(args.format);
    if (args.scope !== undefined && (!manufacture || args.part || !["product", "all"].includes(args.scope)))
      throw localizedError("请选择 STEP 或 STL 的导出范围", "Choose a valid STEP or STL export scope");
    const suffix = member ? "-" + cleanName(member.name) + "-" + createHash("sha256").update(member.id).digest("hex").slice(0, 8)
      : args.format === "project" ? "-project" : args.scope === "all" ? "-all" : "";
    const name = cleanName(task.title) + "-v" + state.revision + suffix;
    let bytes, report,
      mediaType = "application/octet-stream";
    switch (args.format) {
      case "step":
      case "stl":
      case "smp":
      case "smb": {
        const api = await this.kernel();
        const excluded = manufacture && !args.part && args.scope !== "all" ? parts.filter(p => p.properties?.reference) : [];
        const included = member ? [member] : parts.filter(p => !excluded.includes(p));
        const origins = externalOrigins(state.featureModel, o => o.ref === state.featureModel.output &&
          (!o.partId || included.some(p => p.id === o.partId)));
        const output = api.exportGeometry(await this.shape(saved), args.format, args.part, new Set(excluded.map(p => p.id)), origins);
        bytes = output.bytes;
        const summary = ({ id, name }) => ({ id, name });
        report = { included: included.map(summary), ...(origins.length && { sources: origins }),
          excluded: (member ? parts.filter(p => p !== member) : excluded).map(summary), unit: "mm", readback: output.readback };
        break;
      }
      case "project": {
        if (args.part) throw localizedError("工程包包含所有零件", "Project archives include all parts");
        const files = this.exclusive(() => {
          const [, , current] = this.locate(key);
          this.expect(current.models[state.modelFile].head, { expectedRevision: state.revision });
          for (const file of Object.keys(current.models)) modelPath(root, file);
          return projectArchive(root, current, state.modelFile);
        });
        bytes = Buffer.from(zipSync(files));
        mediaType = "application/zip";
        break;
      }
      case "zip": {
        if (args.part) throw localizedError("零件导出请选择 STEP、STL 或 SMP", "use STEP, STL or SMP for a part");
        const archive = {};
        for (const entry of fs.readdirSync(saved.folder, { recursive: true, withFileTypes: true })) {
          if (!entry.isFile()) continue;
          const file = join(entry.parentPath, entry.name);
          const path = portable(relative(saved.folder, file));
          if (!path.startsWith("features/cache/")) archive[path] = fs.readFileSync(file);
        }
        if (state.featureModel?.baseRevision) {
          const base = this.snapshot(key, state.featureModel.baseRevision, state.featureModel.baseModelFile ?? args.modelFile);
          for (const name of ["model.smp", "state.json"])
            archive["features/base/" + name] = fs.readFileSync(join(base.folder, name));
        }
        if (!archive["process/run.json"]) {
          const journal = new ProcessJournal(root, state.modelFile);
          const revision = task.models[state.modelFile].revisions.find(entry => entry.revision === state.revision);
          const run = journal.committed(revision);
          if (run) for (const [name, data] of journal.archive(run)) archive[name] = data;
        }
        bytes = Buffer.from(zipSync(archive));
        mediaType = "application/zip";
        break;
      }
      default:
        throw localizedError("不支持的导出格式", "Unsupported export format");
    }
    const filename = name + "." + (args.format === "project" ? "zip" : args.format);
    const path = inside(root, `exports/${portable(stem(state.modelFile))}/${filename}`);
    this.write(path, bytes);
    return {
      name: filename,
      report,
      path,
      mediaType,
      data: bytes.toString("base64"),
      revision: Number(args.revision),
      modelFile: state.modelFile,
    };
  }
  async variants(key, args) {
    const base = this.snapshot(key, undefined, args.modelFile);
    this.expect(base?.state.revision || 0, args);
    if (!base) throw localizedError("请先完成建模", "build a model first");
    if (this.project(key, args.modelFile, args.contextId).workingTreeChanged)
      throw new Conflict("模型工作文件已修改，请先保存或导入修改", "Save or import the modified model working files first.");
    if (!Array.isArray(args.variants) || !args.variants.length || args.variants.length > 20)
      throw localizedError("请提供 1 至 20 个规格", "provide 1–20 variants");
    const [root, , task] = this.locate(key), directory = root, seen = new Set();
    for (const variant of args.variants) {
      const name = portable(relative(directory, modelPath(directory, variant.modelFile)));
      const normalized = process.platform === "win32" ? name.toLowerCase() : name;
      if (seen.has(normalized) || task.models[name] || paths(directory, name).some(path => fs.existsSync(path)))
        throw localizedError("规格文件已存在或重复", "variant file exists or is duplicated", `: ${name}`);
      seen.add(normalized);
    }
    const candidates = [];
    for (const variant of args.variants) {
      const result = await this.build(key, { modelFile: variant.modelFile, expectedRevision: 0,
        baseModelFile: args.modelFile, baseRevision: args.expectedRevision, operations: variant.operations, parameters: variant.parameters,
        checks: variant.checks, summary: variant.name || variant.modelFile, commit: false, preserveSelection: true }, true);
      if (result.validation.passed === false) throw localizedError("规格检查失败", "variant checks failed", `: ${variant.modelFile}`);
      candidates.push({ ...variant, runId: result.runId });
    }
    const items = [];
    try {
      for (const variant of candidates) {
        const result = await this.commitCandidate(key, { modelFile: variant.modelFile, expectedRevision: 0,
          runId: variant.runId, summary: variant.name || variant.modelFile, preserveSelection: true });
        const item = { modelFile: variant.modelFile, revision: result.head, name: variant.name,
          metrics: result.design.metrics, exports: [] };
        items.push(item);
        for (const format of args.formats || []) {
          const { path, name } = await this.export(key, { modelFile: variant.modelFile, revision: result.head, format });
          item.exports.push({ path, name, format });
        }
      }
    } catch (error) {
      appendErrorDetail(error, "已保存规格", "Saved variants", `: ${JSON.stringify(items)}`);
      throw error;
    }
    return { modelFile: args.modelFile, revision: args.expectedRevision, items };
  }
  async dispatch(method, args = {}) {
    if (method === "validate_commands" && args.diagnose === true) {
      const { diagnose, ...request } = args;
      try { return { ...await this.dispatch(method, request), valid: true }; }
      catch (error) {
        if (!error.details?.issue) throw error;
        return { valid: false, committed: false, head: args.expectedRevision, modelFile: args.modelFile, issue: error.details.issue,
          ...(error.details.external && { external: error.details.external }) };
      }
    }
    if (metadataWrites.has(method) || (method === "workspace" && ["archive", "reopen"].includes(args.action)))
      return this.exclusive(() => this.mutate(method, args));
    if (method === "commands" || method === "command_schema") {
      const { catalog } = await import("./commands.js");
      const commands = catalog(args);
      return method === "commands" && !args.details
        ? commands.map(({ id, label, output, mode }) => ({ id, label, output, mode }))
        : commands;
    }
    if (method === "api") return readApi(args);
    if (method === "health")
      return {
        ready: true,
        kernel: (await this.kernel()).kernelName,
        node: process.versions.node,
      };
    if (method === "list")
      return this.workspaces()
        .flatMap(([root, data]) =>
          Object.values(data.projects).map((task) =>
            this.row(root, task),
          ),
        );
    if (method === "by_session") return this.exclusive(() => {
      for (const [, data] of this.workspaces())
        for (const task of Object.values(data.projects))
          if (task.sessions.includes(args.sessionId)) {
            const contextId = "agent:" + args.sessionId;
            return this.project(task.id, task.agentModels?.[contextId], contextId);
          }
      throw localizedError("当前会话未绑定 MiniCAD 设计任务", "This session is not bound to a MiniCAD design");
    });
    if (method === "get") {
      const project = this.project(String(args.projectId), args.modelFile, args.contextId);
      if (args.fromWorkbench) expectWorkspace(project.selectedModelFile, project.modelFile);
      return project;
    }
    const { key, task, directory, modelFile, row } = this.target(method, args);
    if (method === "handoff") return handoff(this, key, { ...args, modelFile });
    if (method === "solve_sketch") {
      this.expect(row.head, args);
      const { solveSketch } = await import("./sketch-solver.js");
      const drawing = args.drawing;
      validate(drawing, drawingSchema, "drawing");
      const bound = drawing.constraints.some(rule => rule.value?.parameter !== undefined);
      const resolved = bound ? values(drawing, this.snapshot(key, row.head, modelFile)?.state.featureModel?.values) : drawing;
      return { modelFile, revision: row.head, ...solveSketch(resolved, args.drag) };
    }
    if (method === "workspace") {
      if (args.action !== "fork") throw localizedError("不支持的工作空间操作", "Unsupported workspace action");
      return forkWorkspace(this, key, { ...args, modelFile });
    }
    if (method === "evaluate" || method === "program") {
      this.expect(row.head, args);
      const { evaluateBatch, runProgram } = await import("./experiments.js");
      if (method === "program") return runProgram(this, key, { ...args, modelFile });
      const base = this.snapshot(key, args.expectedRevision, modelFile);
      return evaluateBatch({ ...this.featureContext(key, modelFile, base), directory }, { ...args, modelFile }, this, key);
    }
    if (method === "process_location") return { directory, modelFile };
    if (["process_state", "process_history", "checkpoint_file"].includes(method)) {
      const journal = new ProcessJournal(directory, modelFile);
      if (method === "process_state") return journal.describe(journal.latest());
      if (method === "process_history") return journal.history(args.revision);
      if (method === "checkpoint_file") return journal.preview(args.runId, args.sequence);
    }
    if (method === "variants") return this.variants(key, { ...args, modelFile });
    if (["scene", "context"].includes(method)) {
      this.expect(row.head, args);
      const base = this.snapshot(key, row.head, modelFile);
      const model = task.models[modelFile];
      const state = base?.state;
      const contextId = method === "context" && args.workbench ? undefined : args.contextId;
      const current = viewState(model, contextId);
      if (method === "context") {
        const { inspectContext } = await import("./design-scene.js");
        const entry = model?.revisions.find(item => item.revision === row.head);
        const committed = entry && { revision: entry.revision, parent: entry.parent, actor: revisionActor(directory, entry),
          summary: entry.summary, changes: state.review };
        return { head: row.head, modelFile, committed, undoneRevisions: model?.redo ?? [], inspection: state?.inspection, drawings: state?.drawings,
          ...inspectContext(state, current?.view, args) };
      }
      const context = designContext(state, current?.view);
      if (!base || !context.shown.length) return { context, ranges: [], preview: null };
      const { readScene } = await import("./features.js");
      return { context, ...readScene({ ...this.featureContext(key, modelFile, base), directory,
        current: !state.featureModel ? await this.shape(base) : null }, context) };
    }
    if (method === "revision_state") {
      const saved = this.snapshot(key, args.revision, modelFile);
      if (!saved) throw localizedError("版本不存在", "Version not found");
      return { ...saved.state, geometryScope: createHash("sha256").update(`${key}\0${modelFile}`).digest("hex").slice(0, 24) };
    }
    if (method === "relationships" || method === "document" || method === "graph") {
      if (args.runId !== undefined && args.revision !== undefined)
        throw localizedError("请选择已保存版本或候选记录之一", "specify a saved revision or a candidate runId");
      const candidate = args.runId === undefined ? null : new ProcessJournal(directory, modelFile).candidateSnapshot(args.runId);
      if (candidate) this.expect(row.head, { expectedRevision: candidate.run.baseRevision });
      const saved = candidate ?? this.snapshot(key, args.revision, modelFile);
      const target = { modelFile, revision: candidate?.run.candidateRevision ?? saved?.state.revision ?? 0,
        ...(candidate ? { runId: candidate.run.id, baseRevision: candidate.run.baseRevision, committed: false } : {}) };
      if (method === "relationships") return { ...target, relationships: saved?.state.relationships ?? [], ...assemblyMobility(saved?.state) };
      if (method === "graph") {
        const { stateGraph } = await import("./engineering.js");
        if (!saved) throw localizedError("版本不存在", "Version not found");
        return { ...target, ...stateGraph(saved.state, args.root) };
      }
      return { ...target, unit: "mm", angleUnit: "deg", objects: designObjects(saved?.state), inspection: saved?.state.inspection, drawings: saved?.state.drawings,
        product: saved && productSummary(saved.state), assembly: saved?.state.featureModel?.assembly,
        featureModel: saved?.state.featureModel ?? null };
    }
    if (method === "publish_panel") return this.publishPanel(key, { ...args, modelFile });
    if (method === "read_panel") {
      const { project, panel } = this.readPanel(key, { ...args, modelFile });
      return { modelFile, head: project.head, parameterPanelRecipes: project.parameterPanelRecipes,
        parameterPanel: panel && { ...project.parameterPanel, values: panel.values, baseRevision: panel.baseRevision,
          recipe: panelRecipeKind(panel), ...this.panelRecipe(panel) } };
    }
    if (["apply_panel", "preview_panel", "trial_panel"].includes(method))
      return this.adjustPanel(key, { ...args, modelFile }, method);
    if (method === "compare" || method === "compare_geometry") {
      const summary = method === "compare_geometry";
      if (args.targetModelFile != null && args.targetModelFile !== modelFile)
        throw localizedError("版本对比仅限当前工作空间", "Version comparison is limited to the current workspace");
      let candidate;
      if (summary) {
        if ((args.runId === undefined) === (args.targetRevision === undefined))
          throw localizedError("请指定目标版本或候选记录之一", "specify exactly one of targetRevision and runId");
        if (args.runId !== undefined) {
          candidate = new ProcessJournal(directory, modelFile).candidateSnapshot(args.runId);
          this.expect(row.head, { expectedRevision: candidate.run.baseRevision });
        }
      }
      const base = this.snapshot(key, args.baseRevision, modelFile);
      const target = candidate ?? this.snapshot(key, args.targetRevision, modelFile);
      if (!base || !target) throw localizedError("版本不存在", "Version not found");
      const api = await this.kernel(), shapes = [];
      try {
        if (!base.state.metrics.solidCount || !target.state.metrics.solidCount)
          throw localizedError("材料对比需要两个实体版本", "Material comparison requires two solid revisions");
        shapes.push(await this.shape(base));
        shapes.push(await this.shape(target));
        const revisions = { projectId: key, modelFile, baseRevision: base.state.revision,
          products: { base: productSummary(base.state), target: productSummary(target.state) },
          inspections: { base: base.state.inspection, target: target.state.inspection },
          targetRevision: candidate?.run.candidateRevision ?? target.state.revision };
        if (summary) Object.assign(revisions, candidate ? { runId: candidate.run.id,
          candidateBaseRevision: candidate.run.baseRevision, committed: false } : { committed: true });
        let regions;
        try {
          if (summary) {
            const diff = api.compareGeometry(...shapes);
            return { ...revisions, ...(diff.mode === "members" && metricComparison(base.state, target.state)), ...diff };
          }
          regions = api.compareShapes(...shapes);
        } catch (error) {
          if (!api.booleanFailure(error)) throw error;
          if (summary) return { ...revisions, ...metricComparison(base.state, target.state) };
          return { ...revisions, ...metricComparison(target.state, base.state), ...api.compareMembers(shapes[1], shapes[0]) };
        }
        return {
          ...revisions,
          ...Object.fromEntries(Object.entries(regions).map(([name, region]) => [name, region ? {
            volume: region.metrics.volume,
            preview: Buffer.from(encodePreview(region.preview)).toString("base64"),
          } : null])),
        };
      } finally {
        shapes.flat().forEach(shape => shape.dispose());
      }
    }
    if (method === "preview_file") {
      if (args.expectedRevision !== undefined) this.expect(row.head, args);
      if (args.runId !== undefined) {
        const { run, folder } = new ProcessJournal(directory, modelFile).pendingCandidate(args.runId);
        this.expect(run.baseRevision, args);
        const path = join(folder, "preview.bin");
        return { path, byteLength: fs.statSync(path).size, modelFile, revision: run.candidateRevision, runId: run.id };
      }
      const revision = args.revision ?? row.head;
      const saved = this.snapshot(key, revision, modelFile);
      if (!saved) throw localizedError("请先完成建模", "build a model first");
      const path = join(saved.folder, "preview.bin");
      let valid = false;
      try {
        valid =
          saved.state.previewVersion === PREVIEW_VERSION &&
          fs.statSync(path).size === saved.state.preview?.byteLength &&
          hashFile(path) === saved.state.preview.digest;
      } catch {
      }
      if (!valid) {
        const api = await this.kernel();
        const bytes = encodePreview(api.previewShape(await this.shape(saved)));
        const state = {
          ...saved.state,
          previewVersion: PREVIEW_VERSION,
          preview: {
            ...previewInfo(bytes),
            digest: createHash("sha256").update(bytes).digest("hex"),
          },
        };
        const changes = new Map([
            [path, bytes],
            [join(saved.folder, "state.json"), jsonBytes(state)],
          ]);
        const metadata = paths(directory, modelFile)[1];
        this.exclusive(() => {
          if (saved.state.revision === row.head && equalBytes(fileBytes(metadata), jsonBytes(saved.state)))
            changes.set(metadata, jsonBytes(state));
          this.commit(changes);
        });
      }
      return {
        path,
        byteLength: fs.statSync(path).size,
        modelFile,
        revision,
      };
    }
    if (method === "edit_relationships")
      return this.build(key, { ...args, modelFile, relationshipOperations: args.operations });
    if (method === "execute" || method === "validate_commands") {
      const { expectedRevision, requests, checks, summary, commit, fromWorkbench, preserveSelection } = args;
      let { operations } = args;
      this.expect(row.head, args);
      if (requests !== undefined) {
        if (operations !== undefined) throw localizedError("请分开提交建模与查询", "Send edits and queries separately");
        const { requestCommands } = await import("./features.js");
        const base = args.runId ? new ProcessJournal(directory, modelFile).candidateSnapshot(args.runId) : this.snapshot(key, undefined, modelFile);
        if (base?.run) this.expect(base.run.baseRevision, args);
        const files = new Map();
        const results = requestCommands({ ...this.featureContext(key, modelFile, base), directory, requests, files,
          current: base && !base.state.featureModel ? await this.shape(base) : null, withData: fromWorkbench });
        if (files.size) this.commit(files);
        return { modelFile, head: row.head, results };
      }
      if (!operations || args.runId) throw localizedError("请提供建模操作", "Supply operations for the saved version");
      const view = viewState(task.models[modelFile], args.contextId)?.view;
      const component = view?.component;
      if (component && component !== "root" && Array.isArray(operations)) {
        const existing = new Set(this.snapshot(key, row.head, modelFile)?.state.featureModel?.features.map(f => f.id));
        operations = operations.map(op => op.op === "upsert" && !existing.has(op.id) && !op.component ? { ...op, component } : op);
      }
      if (method === "validate_commands" || (fromWorkbench && commit === false)) {
        const base = this.snapshot(key, undefined, modelFile);
        const api = await this.kernel();
        const { shape, featureModel, featureChanges, scene, objects } = await evaluateRecipe(api, { featureOperations: operations }, {
          directory, shape: base && !base.state.featureModel ? await this.shape(base) : null,
          featureContext: { ...this.featureContext(key, modelFile, base), scene: args.scene ? view ?? {} : undefined },
        });
        const { preview, metrics, parts, geometryType } = api.describeShape(shape, true);
        const validation = buildValidation(api, shape, { checks, parameters: featureModel?.values ?? {} }, api.modelScope(key, modelFile), row.head, featureModel);
        requirePassedChecks(validation);
        const result = { head: row.head, modelFile, metrics, parts, geometryType, validation, committed: false, featureChanges, output: featureModel?.output ?? "base",
          inspection: inspectDesign(api, shape, base?.state, operations, featureModel, api.modelScope(key, modelFile), row.head),
          drawings: api.updateDrawings(shape, base?.state, operations, featureModel, objects),
          review: reviewChanges(base?.state, { metrics, parts, featureModel }, featureChanges),
          values: featureModel?.values ?? {}, ranges: scene?.ranges,
          ...(args.pairs ? { fit: api.inspectFit(shape, args.pairs) } : {}) };
        if (method === "execute") result.preview = scene ? scene.preview : Buffer.from(encodePreview(preview)).toString("base64");
        return result;
      }
      return this.build(key, { modelFile, expectedRevision, featureOperations: operations, checks, summary, commit, fromWorkbench, preserveSelection, contextId: args.contextId });
    }
    if (method === "build" || method === "edit" || method === "import")
      return this.build(key, args, method === "edit");
    if (method === "commit") {
      try { return await this.commitCandidate(key, { ...args, modelFile }); }
      catch (error) { error.phase ||= "publishing"; error.runId = args.runId; throw error; }
    }
    if (method === "set_geometry_id_format")
      return this.setGeometryIdFormat(key, modelFile, row.head, args);
    if (["query", "measure", "check", "inspect", "geometry_annotation", "trace", "inspect_sheet_metal", "fit", "motion"].includes(method)) {
      this.expect(row.head, args);
      const candidate = args.runId ? new ProcessJournal(directory, modelFile).candidateSnapshot(args.runId) : null;
      if (candidate) this.expect(candidate.run.baseRevision, args);
      const saved = candidate ?? this.snapshot(key, undefined, modelFile);
      if (!saved) {
        if (method === "query") return { modelFile, revision: 0, items: [] };
        throw localizedError("请先完成建模", "build a model first");
      }
      if (method === "geometry_annotation" && args.objectId && !args.reference) {
        const object = designObjects(saved.state).find(o => o.id === args.objectId && !o.selection);
        if (!object) throw localizedError("所选对象已失效", "Selected object is no longer available");
        return { projectId: key, modelFile, expectedRevision: row.head, kind: "object",
          objectId: object.id, partId: object.partId, label: object.name, type: object.type,
          featureId: object.sourceRef ?? object.ref, note: String(args.note || "") };
      }
      const api = await this.kernel(),
        shape = await this.shape(saved),
        scope = api.modelScope(key, candidate ? `${modelFile}@${args.runId}` : modelFile);
      const revision = candidate ? candidate.run.candidateRevision : row.head;
      const result = { modelFile, revision, ...(candidate ? { runId: args.runId, committed: false } : {}) };
      if (method === "inspect") {
        try {
          const inspection = inspectDesign(api, shape, saved.state, [], saved.state.featureModel, scope, revision);
          return { ...result, inspection: inspection ?? null, ...(args.pairs && { fit: api.inspectFit(shape, args.pairs, args.tolerance) }) };
        } finally { shape.dispose(); }
      }
      if (method === "trace") {
        const { traceGeometry } = await import("./feature-trace.js");
        try {
          return { ...result, ...traceGeometry({ ...this.featureContext(key, modelFile, saved), directory },
            shape, args.reference, scope, revision) };
        } finally { shape.dispose(); }
      }
      if (method === "fit") {
        try { return { ...result, items: api.inspectFit(shape, args.pairs, args.tolerance) }; }
        finally { shape.dispose(); }
      }
      if (method === "motion") {
        try {
          const { inspectMotion } = await import("./motion.js");
          return { ...result, ...inspectMotion(shape, saved.state, args) };
        } finally { shape.dispose(); }
      }
      if (method === "inspect_sheet_metal") {
        try { return { ...result, ...api.inspectSheetMetal(shape, args) }; }
        finally { shape.dispose(); }
      }
      if (method === "query" && args.kind === "parts") {
        const objects = new Map(designObjects(saved.state).map(item => [item.partId, item]));
        const items = (api.partInfo(shape) ?? []).map(part => {
          const object = objects.get(part.id);
          return object ? { ...part, objectId: object.id, properties: object.properties,
            featureIds: object.featureIds, parameterIds: object.parameterIds } : part;
        });
        shape.dispose();
        return { ...result, kind: "parts", items };
      }
      if (method === "geometry_annotation") {
        const objects = designObjects(saved.state);
        const describe = reference => {
          const { kind, geometry: item } = api.describeReference(
            shape, reference, scope, row.head, saved.state.geometryIds,
          );
          const owner = objects.find(o => o.ref === (saved.state.featureModel?.output ?? "base") &&
            (item.part ? o.partId === item.part : o.item == null));
          return { projectId: key, modelFile, expectedRevision: row.head, objectId: owner?.id,
            reference: item.id, kind, label: item.displayId, note: String(args.note || ""), geometry: item };
        };
        try { return args.references ? { ...result, items: args.references.map(describe) } : describe(args.reference); }
        finally { shape.dispose(); }
      }
      if (method === "measure")
        return {
          ...result,
          items: api.measureShape(
            shape,
            args.measurements,
            scope,
            revision,
            saved.state.featureModel,
          ),
        };
      if (method === "check")
        return {
          ...result,
          ...api.checkShape(
            shape,
            args.checks,
            scope,
            revision,
            saved.state.featureModel,
          ),
        };
      return {
        ...result,
        kind: args.kind || "faces",
        items: api.queryShape(
          shape,
          revision,
          args.kind,
          args.selector,
          scope,
          saved.state.geometryIds,
          args.edgeParameters,
        ),
      };
    }
    if (method === "export") return this.export(key, { ...args, modelFile });
    if (method === "reference_file") {
      const entry = task.attachments?.find(
        (item) => item.id === args.attachmentId,
      );
      if (!entry) throw localizedError("参考文件不存在", "Reference file not found");
      return {
        name: entry.name,
        mediaType: "application/pdf",
        data: fs.readFileSync(inside(directory, entry.path)).toString("base64"),
      };
    }
    throw localizedError("不支持的操作", "Unsupported operation");
  }
  target(method, args) {
    const key = String(args.projectId),
      [root, data, task] = this.locate(key),
      directory = root,
      modelFile =
        args.modelFile === undefined
          ? task.modelFile
          : portable(
              relative(directory, modelPath(directory, args.modelFile)),
            ),
      row = this.row(root, { ...task, modelFile });
    const switching = method === "select_model" || (method === "workspace" && args.action === "reopen");
    if (args.fromWorkbench && !switching && method !== "process_location") expectWorkspace(task.modelFile, modelFile);
    return { key, root, data, task, directory, modelFile, row };
  }
  mutate(method, args) {
    if (method === "open_design") return this.openDesign(args.path);
    if (method === "create") return this.openDesign(args.path || this.managedDirectory(args.title), args.title);
    if (method === "close_design") {
      const [root] = this.locate(args.projectId);
      this.commit(new Map([[this.registry, jsonBytes({ version: 1, paths: this.registered().filter(path => path !== root) })]]));
      return { closed: true };
    }
    const { key, root, data, task, directory, modelFile, row } = this.target(method, args);
    if (method === "workspace") return archiveWorkspace(this, key, { ...args, modelFile });
    if (method === "set_context") {
      this.expect(row.head, args);
      const state = this.snapshot(key, row.head, modelFile)?.state;
      const model = task.models[modelFile], contextId = args.contextId;
      const current = viewState(model, contextId);
      const view = updateView(state, current?.view, args.patch);
      const version = model ? id() : null;
      if (model) {
        const target = contextId ? ((model.views ??= {})[contextId] ??= {}) : model;
        target.view = view;
        target.viewVersion = version;
        this.saveWorkspace(root, data);
      }
      return { ...designContext(state, view), viewVersion: version };
    }
    if (method === "select_model") {
      if (args.contextId) {
        this.expect(task.models[modelFile]?.head ?? 0, args);
        (task.agentModels ??= {})[args.contextId] = modelFile;
      } else task.modelFile = modelFile;
      this.saveWorkspace(root, data);
      return this.project(key, modelFile, args.contextId);
    }
    if (["restore", "undo", "redo"].includes(method)) {
      this.expect(row.head, args);
      const model = task.models[modelFile];
      const current = this.snapshot(key, row.head, modelFile);
      const revision = method === "undo" && current ? current.state.parent ?? 0 :
        method === "redo" ? model?.redo?.at(-1) : method === "restore" ? args.revision : undefined;
      if (revision == null || !model || (!revision && method !== "undo"))
        throw localizedError("版本不存在", "Version not found");
      if (revision !== row.head) {
        const saved = this.snapshot(key, revision, modelFile);
        const files = paths(directory, modelFile, saved?.state ?? current.state);
        if (this.project(key, modelFile, args.contextId).workingTreeChanged || (!current && files.some(path => fs.existsSync(path))))
          throw new Conflict("模型工作文件已修改，请先保存或导入修改", "Save or import the modified model working files first.");
        const changes = new Map(files.map((file, index) => [
          file, saved ? fs.readFileSync(join(saved.folder, [geometryFile(saved.state), "state.json"][index])) : null,
        ]));
        if (saved) switchOutput(changes, directory, modelFile, current?.state, saved.state);
        model.redo = method === "undo" ? [...model.redo ?? [], row.head] : method === "redo" ? model.redo.slice(0, -1) : [];
        rebuildViews(model, current?.state, saved?.state);
        model.head = revision;
        model.updated = task.updated = now();
        if (!args.preserveSelection) task.modelFile = modelFile;
        changes.set(this.designFile(root), this.workspaceBytes(data));
        this.commit(changes);
      }
      return this.project(key, modelFile, args.contextId);
    }
    if (method === "fork_project") {
      if (args.sessionId && this.workspaces().flatMap(([, data]) => Object.values(data.projects)).some(project => project.sessions.includes(args.sessionId)))
        throw new Conflict("会话已绑定另一个设计", "This conversation is bound to another design.");
      const target = args.path ? fs.realpathSync(args.path) : this.managedDirectory(args.title || task.title);
      if (!fs.statSync(target).isDirectory() || fs.readdirSync(target).length)
        throw localizedError("另存为需要一个空文件夹", "save as requires an empty folder");
      if (!relative(directory, target).startsWith("..") || !relative(target, directory).startsWith(".."))
        throw localizedError("任务目录无法安全迁移", "The design folder cannot be safely moved");
      const all = entries(directory).filter(entry => !relative(directory, entry.path).split(sep).includes(".cad-process"));
      const changes = new Map();
      for (const entry of all) {
        const path = join(target, relative(directory, entry.path));
        if (entry.directory) fs.mkdirSync(path, { recursive: true });
        else changes.set(path, fs.readFileSync(entry.path));
      }
      const branch = { ...structuredClone(task), id: id(), title: args.title || basename(target),
        sessions: args.sessionId ? [args.sessionId] : [], activeSessionId: args.sessionId || null,
        created: now(), updated: now() };
      delete branch.agentModels;
      for (const [file, model] of Object.entries(branch.models)) {
        delete model.views;
        const journal = new ProcessJournal(directory, file), runs = journal.runs();
        for (const entry of model.revisions) {
          const run = journal.committed(entry, runs);
          if (!run) continue;
          entry.processRunId = run.id;
          for (const [name, bytes] of journal.archive(run)) {
            const path = inside(target, `${entry.folder}/${name}`);
            if (!changes.has(path)) changes.set(path, bytes);
          }
        }
      }
      changes.set(this.designFile(target), jsonBytes(branch));
      changes.set(this.registry, jsonBytes({ version: 1, paths: [target, ...this.registered()] }));
      this.commit(changes);
      return this.project(branch.id);
    }
    if (method === "attach") {
      const content = Buffer.from(args.data, "base64");
      if (
        content.length > 20 * 1024 * 1024 ||
        !content.subarray(0, 5).equals(Buffer.from("%PDF-"))
      )
        throw localizedError("请选择不超过 20 MB 的 PDF 文件", "Choose a PDF file no larger than 20 MB");
      const name = cleanName(String(args.name).split(/[/\\]/).at(-1)),
        original = inside(directory, `references/${name}`);
      let target = original,
        number = 2;
      while (fs.existsSync(target) && !fs.readFileSync(target).equals(content))
        target = `${stem(original)}_${number++}${extname(original)}`;
      task.attachments ||= [];
      task.attachments.push({
        id: id(),
        name,
        bytes: content.length,
        path: portable(relative(directory, target)),
      });
      task.updated = data.updated = now();
      this.commit(
        new Map([
          [target, content],
          [this.designFile(root), this.workspaceBytes(data)],
        ]),
      );
      return this.project(key);
    }
    if (method === "rename") {
      const title = String(args.title || "")
        .trim()
        .slice(0, 100);
      if (!title) throw localizedError("请输入设计名称", "Enter a design name");
      const parent = dirname(root), target = availableDirectory(parent, args.directoryName || title, root);
      const settingsRelative = relative(root, this.root);
      if (parent === root || dirname(target) !== parent || !settingsRelative ||
          (!settingsRelative.startsWith(`..${sep}`) && settingsRelative !== ".." && !isAbsolute(settingsRelative)))
        throw localizedError("任务目录无法安全迁移", "The design folder cannot be safely moved");
      task.title = title; task.updated = now();
      const known = this.registered();
      this.commit(new Map([[this.designFile(target), this.workspaceBytes(data)],
        [this.registry, jsonBytes({ version: 1, paths: known.map(path => path === root ? target : path) })]]),
        target === root ? [] : [{ from: root, to: target }]);
      return this.project(key);
    } else if (method === "bind") {
      if (
        this.workspaces().flatMap(([, data]) => Object.values(data.projects)).some(
          (p) => p.id !== key && p.sessions.includes(args.sessionId),
        )
      )
        throw new Conflict("会话已绑定另一个设计", "This conversation is bound to another design.");
      if (!task.sessions.includes(args.sessionId)) task.sessions.push(args.sessionId);
      task.activeSessionId = args.sessionId;
    } else if (method === "select_session") {
      if (!task.sessions.includes(args.sessionId)) throw localizedError("会话不属于当前设计", "session does not belong to this design");
      task.activeSessionId = args.sessionId;
    } else if (method === "message") {
      task.started ||= args.role === "user";
      if (args.role === "user" && task.sessions.includes(args.sessionId))
        (task.agentModels ??= {})["agent:" + args.sessionId] = task.modelFile;
    } else throw localizedError("不支持的操作", "Unsupported operation");
    task.updated = now();
    this.saveWorkspace(root, data);
    return method === "message"
      ? { saved: true }
      : this.project(key);
  }
}
