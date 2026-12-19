import fs from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { localizedError } from "../shared/errors.js";
import { geometryFile, inside, jsonBytes } from "./files.js";
import { ProcessJournal } from "./process.js";

function copyMaterials(snapshot, source) {
  const root = snapshot.run ? join(snapshot.folder, "..") : snapshot.folder;
  const files = new Map([["operations.json", jsonBytes(source)]]);
  for (const name of ["features", "build", "inputs", "panel", "panel.json"]) {
    const path = join(root, name);
    if (!fs.existsSync(path)) continue;
    if (fs.statSync(path).isFile()) {
      files.set(name, fs.readFileSync(path));
      continue;
    }
    for (const entry of fs.readdirSync(path, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = join(entry.parentPath, entry.name);
      const relative = file.slice(root.length + 1).replaceAll("\\", "/");
      files.set(relative, fs.readFileSync(inside(root, relative)));
    }
  }
  return files;
}

export function archiveWorkspace(store, key, args) {
  const { modelFile, action } = args;
  const [directory, data, task] = store.locate(key);
  const model = task.models[modelFile];
  store.expect(model?.head ?? 0, args);
  if (!model?.workspace) throw localizedError("请选择独立工作空间", "Select an independent workspace");
  if (action === "archive" && task.modelFile === modelFile && args.preserveSelection)
    throw Object.assign(localizedError("工作台正在使用此模型", "The workbench is using this model"), { code: "MODEL_IN_USE", status: 409 });
  model.workspace.archived = action === "archive";
  if (model.workspace.archived && task.modelFile === modelFile) task.modelFile = model.workspace.origin;
  task.updated = model.updated = Date.now() / 1000;
  store.saveWorkspace(directory, data);
  return store.project(key, args.preserveSelection ? modelFile : undefined, args.contextId);
}

export async function changeWorkspace(store, key, args) {
  const { action, modelFile, revision, runId, name, summary, expectedRevision } = args;
  const [directory, , task] = store.locate(key);
  const model = task.models[modelFile];
  store.expect(model?.head ?? 0, args);
  const fork = action === "fork";
  if (!fork && (action !== "adopt" || !model?.workspace || runId || revision != null))
    throw localizedError("请选择待采用的工作空间", "Select the workspace head to adopt");
  if (revision != null && runId) throw localizedError("请选择单一版本", "Choose one revision or trial");
  const snapshot = runId ? new ProcessJournal(directory, modelFile).candidateSnapshot(runId) :
    store.snapshot(key, revision ?? expectedRevision, modelFile);
  if (!snapshot) throw localizedError("版本不存在", "Version not found");
  if (runId) store.expect(snapshot.run.baseRevision, args);
  const base = snapshot.run?.baseRevision ?? snapshot.state.revision;
  const workspace = fork ? { origin: modelFile, revision: base, name: name?.trim() || (model?.workspace?.name ?? modelFile) + " · v" + base + " · " + (Object.keys(task.models).length + 1),
    ...(runId ? { runId } : {}) } : undefined;
  const target = fork ? "workspaces/" + randomUUID() + ".smp" : model.workspace.origin;
  const expected = fork ? 0 : model.workspace.revision;
  const project = store.project(key, target, args.contextId);
  store.expect(project.head, { expectedRevision: expected });
  if (project.workingTreeChanged || (!expected && project.modelVersion !== "missing:missing"))
    throw localizedError("工作文件有修改", "Working files have changed");
  const { state, folder } = snapshot;
  if (state.featureModel?.baseRevision) state.featureModel.baseModelFile ??= modelFile;
  const source = { tool: "cad_workspace", action, inputModel: modelFile, inputRevision: base, runId };
  const materials = copyMaterials(snapshot, source);
  const bytes = fs.readFileSync(join(folder, geometryFile(state)));
  if (runId) {
    const api = await store.kernel();
    api.requireNames(await store.shape(snapshot));
    if (state.validation?.passed === false)
      throw Object.assign(localizedError("尺寸检查未通过", "Dimensional checks failed"), { validation: state.validation });
  }
  const previewBytes = fs.readFileSync(join(folder, "preview.bin"));
  return store.exclusive(() => {
    store.expect(store.project(key, modelFile).head, args);
    if (runId) {
      new ProcessJournal(directory, modelFile).pendingCandidate(runId);
      store.expectCandidatePanel(key, args, snapshot.run, materials);
    }
    const current = store.project(key, target);
    if (current.modelVersion !== project.modelVersion) throw localizedError("工作文件有修改", "Working files have changed");
    return store.publish(key, target, state, bytes, summary || workspace?.name || model.workspace.name, expected,
      store.prepareInputs(directory, target, state), materials, {
        actor: args.fromWorkbench ? "user" : "agent", selectModel: !args.preserveSelection,
        contextId: args.contextId, previewBytes, workspace, source,
      });
  });
}
