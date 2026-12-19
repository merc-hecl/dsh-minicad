import { createWorkspace } from "../shared/workspace.js";
import { createWorker } from "./worker.js";

export { createWorkspace };

export async function withWorkspace({ projectId, modelFile, dataDir }, run) {
  const worker = createWorker({ dataDir });
  try {
    const call = (method, args) => worker.call(method, { ...args, projectId, contextId: "script" });
    const project = await call("get", { modelFile });
    return await run(createWorkspace(call, { modelFile: project.modelFile, expectedRevision: project.head }));
  } finally {
    await worker.dispose();
  }
}
