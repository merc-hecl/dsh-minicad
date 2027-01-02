import fs from "node:fs";
import { join, relative, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { geometryFile, inside, jsonBytes, readModelState } from "./files.js";
import { ProcessJournal } from "./process.js";
import { recordFiles } from "./handoff.js";
import { localizedError } from "../shared/errors.js";

const portable = path => path.split(sep).join("/");

export function projectArchive(root, task, modelFile) {
  const project = { ...structuredClone(task), id: randomUUID().replaceAll("-", ""), modelFile, sessions: [], activeSessionId: null };
  delete project.agentModels;
  const files = Object.create(null);
  function collect(prefix) {
    const folder = inside(root, prefix);
    if (!fs.existsSync(folder)) return;
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw localizedError("工程包不支持符号链接", "Project archives do not support symbolic links");
      const name = portable(join(prefix, entry.name));
      if (name.endsWith("/features/cache") || entry.name.startsWith(".")) continue;
      if (entry.isDirectory()) collect(name);
      if (entry.isFile()) files[name] = fs.readFileSync(inside(root, name));
    }
  }
  for (const [modelName, model] of Object.entries(project.models)) {
    delete model.views;
    for (const kind of ["reports", "handoffs"]) {
      for (const record of model[kind] ?? []) Object.assign(files, recordFiles(root, kind, record));
    }
    const journal = new ProcessJournal(root, modelName);
    const runs = journal.runs();
    for (const entry of model.revisions) {
      const folder = portable(relative(root, inside(root, entry.folder)));
      collect(folder);
      const state = readModelState(inside(root, folder + "/state.json"));
      const geometry = files[folder + "/" + geometryFile(state)];
      if (!geometry) throw localizedError("工程版本缺少几何文件", "Missing revision geometry", ": " + folder);
      if (entry.revision === model.head) {
        const stem = modelName.slice(0, -4);
        files[state.geometryType === "mesh" ? stem + ".mesh.stl" : modelName] = geometry;
        files[stem + ".state.json"] = files[folder + "/state.json"];
      }
      if (files[folder + "/process/run.json"]) continue;
      const run = journal.committed(entry, runs);
      if (!run) continue;
      entry.processRunId = run.id;
      for (const [name, bytes] of journal.archive(run)) files[folder + "/" + name] = bytes;
    }
  }
  for (const name of ["references", "resources"]) collect(name);
  files[".cad-design.json"] = jsonBytes(project);
  return files;
}
