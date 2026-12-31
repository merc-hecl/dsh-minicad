import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createWorkspace } from "dsh-minicad/workspace";
import { createCadTools } from "dsh-minicad/tools";
import { Store } from "../src/kernel/store.js";

export async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "minicad-dimensions-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const project = await new Store(dir).dispatch("create", { sessionId: "editor" });
  const call = (name, args) => new Store(dir).dispatch(name, { projectId: project.id, ...args });
  const open = expectedRevision => createWorkspace(call, { modelFile: project.modelFile, expectedRevision });
  const tools = new Map(createCadTools(call, async () => project).map(tool => [tool.name, tool]));
  const invoke = (name, args) => tools.get(name).execute(args, { agent: { id: "next" } });
  return { start: open(0), open, invoke, call };
}
