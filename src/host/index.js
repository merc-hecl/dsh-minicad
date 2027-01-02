import z from "@deepseek-ai/schemastery";
import { createWorker } from "./worker.js";
import { errorKey, localizedError } from "../shared/errors.js";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { basename, relative } from "node:path";
import { createModelOpener } from "./model-open.js";
export const inject = [
  "connection",
  "sessionController",
  "agents",
  "workingDirectory",
  "subprocess",
];
export const Config = z.object({
  dataDir: z.string().default(""),
  concurrency: z.number().min(1).max(16).default(2),
  timeout: z.number().min(10000).max(600000).default(120000),
  freecadExecutable: z.string().default(""),
  solidcraftExecutable: z.string().default(""),
  cadAssistantExecutable: z.string().default(""),
  rhinoExecutable: z.string().default(""),
  solidworksExecutable: z.string().default(""),
  inventorExecutable: z.string().default(""),
});
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
const clientMethods = new Set([
  "commands", "command_schema", "document", "graph", "evaluate", "workspace", "context", "set_context", "scene", "undo", "redo", "execute", "fit", "motion",
  "process_state", "process_history",
  "geometry_annotation", "query", "trace", "measure", "inspect", "compare", "export", "handoff", "solve_sketch",
  "list",
  "get", "revision_state", "select_model",
  "rename",
  "attach",
  "reference_file",
  "restore",
  "apply_panel", "preview_panel",
  "health",
  "open_design",
  "close_design",
]);

export async function apply(ctx, config = {}) {
  const worker = createWorker({
    ...config,
    ...(config.dataDir ? {} : { dataDir: undefined }),
  });
  const bySession = new Map(),
    forkBindings = new Map(),
    lastError = new Map(),
    relocating = new Set(),
    jobs = new Set(),
    measurements = new Map();
  let disposed = false;
  const renderRequests = new Map();
  const renderLifetime = new AbortController();
  const tasks = new Set(["build", "import", "edit", "edit_relationships", "execute", "undo", "redo",
    "restore", "commit", "program", "workspace", "variants", "set_geometry_id_format", "publish_panel", "apply_panel", "trial_panel"]);
  const call = async (method, args, signal) => {
    if (!tasks.has(method) || (method === "execute" && (args.requests || args.fromWorkbench && args.commit === false)))
      return worker.call(method, args, signal);
    if (relocating.has(args.projectId)) throw localizedError("正在移动设计目录", "The design directory is being moved");
    const job = { projectId: args.projectId, modelFile: args.modelFile, contextId: args.contextId,
      actor: args.fromWorkbench ? "user" : "agent", controller: new AbortController() };
    jobs.add(job);
    try {
      return await worker.call(method, args, signal ? AbortSignal.any([signal, job.controller.signal]) : job.controller.signal);
    } finally {
      jobs.delete(job);
    }
  };
  const modelOpener = createModelOpener(ctx, config, call);
  const projectForSession = async (sessionId) => {
    await forkBindings.get(sessionId);
    const p = await call("by_session", { sessionId });
    bySession.set(sessionId, p.id);
    await alignDirectory(p, undefined, [sessionId]);
    return p;
  };
  async function alignDirectory(project, signal, sessionIds = [project.activeSessionId]) {
    for (const sessionId of sessionIds.filter(Boolean)) {
      const agent = ctx.agents.get(sessionId);
      if (agent && ctx.workingDirectory.get(agent.session) !== project.workspaceDirectory)
        await ctx.workingDirectory.set(agent, project.workspaceDirectory, signal);
    }
  }
  const sessionRunning = project => project.sessions.some(id => ctx.agents.get(id)?.status === "running");
  const designBusy = project => relocating.has(project.id) || sessionRunning(project) ||
    [...jobs].some(job => job.projectId === project.id);
  async function render(projectId, { views, ...target }, limits, signal) {
    const preview = await call("preview_file", { ...target, projectId }, signal);
    const timeoutMs = 12000;
    const timeout = AbortSignal.timeout(timeoutMs);
    const pending = AbortSignal.any([renderLifetime.signal, timeout, ...(signal ? [signal] : [])]);
    pending.throwIfAborted();
    const id = randomUUID();
    const { promise, resolve, reject } = Promise.withResolvers();
    const abort = () => reject(timeout.aborted
      ? localizedError("拍照超时，请保持此设计的 MiniCAD 工作台打开后重试", "Taking photos timed out. Keep this design's MiniCAD workbench open and try again")
      : localizedError("操作已取消", "Operation cancelled"));
    renderRequests.set(id, { projectId, views, preview, limits, resolve, reject, pending, deadline: Date.now() + timeoutMs });
    pending.addEventListener("abort", abort, { once: true });
    try {
      const photos = await promise;
      const { modelFile, revision, runId } = preview;
      return { photos, modelFile, revision, ...(runId === undefined ? {} : { runId }) };
    } finally {
      pending.removeEventListener("abort", abort);
      renderRequests.delete(id);
    }
  }
  ctx.provide("minicad", { call, projectForSession, render });
  ctx.effect(
    () => () => {
      disposed = true;
      renderLifetime.abort();
      return worker.dispose();
    },
    "minicad: worker",
  );
  const startup = call("list")
    .then((projects) =>
      projects.forEach((p) => {
        for (const sessionId of p.sessions) bySession.set(sessionId, p.id);
      }),
    )
    .catch((error) => ctx.logger.warn(`MiniCAD: ${error.message}`));
  async function bindFork(session) {
    await startup;
    if (disposed || bySession.has(session.id)) return;
    const { parentSession, agentPreset } = session.header;
    let projectId = bySession.get(parentSession);
    if (!parentSession && agentPreset === "minicad") {
      const directory = ctx.workingDirectory.get(session);
      const projects = await call("list");
      projectId = projects.find(project => relative(project.directory, directory) === "")?.id;
    }
    if (!projectId || disposed) return;
    const project = await call("bind", { projectId, sessionId: session.id });
    bySession.set(session.id, projectId);
    await alignDirectory(project, undefined, [session.id]);
  }
  ctx.on("session/created", session => {
    if (!session.header.isSeeded || session.header.origin === "subagent") return;
    const binding = bindFork(session);
    forkBindings.set(session.id, binding);
    binding.catch(error => ctx.logger.warn(`MiniCAD fork binding: ${error.message}`))
      .finally(() => forkBindings.delete(session.id));
  });
  ctx.on("session/event", (session, event) => {
    if (event.type !== "user/message" || event.data.source.kind !== "user") return;
    startup.then(async () => {
      await forkBindings.get(session.id);
      const projectId = bySession.get(session.id);
      if (!projectId || disposed) return;
      await call("message", { projectId, role: "user", sessionId: session.id });
    }).catch(error => ctx.logger.warn(`MiniCAD message: ${error.message}`));
  });
  ctx.on("agent/error", ({ agent, error }) => {
    if (bySession.has(agent.id))
      lastError.set(agent.id, { message: String(error?.message || error), localized: error?.localized });
  });
  ctx.on("agent/status", ({ agent, status }) => {
    if (status === "running" && bySession.has(agent.id)) lastError.delete(agent.id);
  });

  async function createSession(project) {
    const created = await ctx.sessionController.create({ cwd: project.workspaceDirectory, agentPreset: "minicad" });
    const bound = await call("bind", { projectId: project.id, sessionId: created.sessionId });
    bySession.set(created.sessionId, project.id);
    return bound;
  }
  async function ensureSession(project) {
    for (const sessionId of project.sessions) bySession.set(sessionId, project.id);
    return project.activeSessionId ? project : createSession(project);
  }
  async function relocateDesign(method, args, signal) {
    const before = await call("get", { projectId: args.projectId });
    if (designBusy(before)) throw localizedError("当前设计正在构建，请稍后重试", "This design is being built. Try again when it finishes.");
    relocating.add(before.id);
    try {
      for (const sessionId of before.sessions) {
        const found = await ctx.sessionController.resolveAgent(sessionId);
        if (found.error) throw found.error;
      }
      if (sessionRunning(before)) throw localizedError("当前设计正在构建，请稍后重试", "This design is being built. Try again when it finishes.");
      signal?.throwIfAborted();
      const result = await call(method, { ...args, directoryName: undefined });
      try { await alignDirectory(result, undefined, before.sessions); }
      catch (error) {
        const restored = await call(method, { projectId: before.id, title: before.title,
          directoryName: basename(before.directory) });
        await alignDirectory(restored, undefined, before.sessions);
        throw error;
      }
      return result;
    } finally { relocating.delete(before.id); }
  }
  async function rpc(method, args, signal) {
    await startup;
    const { measurementId } = args;
    if (typeof measurementId === "string") {
      const existing = measurements.get(measurementId);
      if (method === "cancel_measurement") {
        if (existing) existing.abort();
        else {
          const canceled = new AbortController();
          canceled.abort();
          measurements.set(measurementId, canceled);
          setTimeout(() => {
            if (measurements.get(measurementId) === canceled) measurements.delete(measurementId);
          }, config.timeout ?? 120000).unref();
        }
        return { canceled: true };
      }
      if (method === "query" || method === "measure") {
        const controller = existing ?? new AbortController();
        measurements.set(measurementId, controller);
        try {
          return await call(method, { ...args, fromWorkbench: true }, AbortSignal.any([signal, controller.signal]));
        } finally {
          measurements.delete(measurementId);
        }
      }
    }
    if (method === "model_apps") return modelOpener.applications();
    if (method === "open_model") return modelOpener.open(args, signal);
    if (method === "create" || method === "open_design") return ensureSession(await call(method, args));
    if (method === "new_session") {
      const project = await call("get", { projectId: args.projectId });
      return createSession(project);
    }
    if (method === "select_session") {
      await forkBindings.get(args.sessionId);
      const project = await call("select_session", args);
      await alignDirectory(project, signal);
      return project;
    }
    if (method === "prepare_session_fork") {
      const project = await call("get", { projectId: args.projectId });
      if (!project.sessions.includes(args.sessionId)) throw localizedError("会话不属于当前设计", "session does not belong to this design");
      return { sessionId: args.sessionId };
    }
    if (method === "rename") return relocateDesign(method, args, signal);
    if (method === "fork_project") {
      const source = await call("get", { projectId: args.projectId });
      if (designBusy(source)) throw localizedError("当前设计正在构建，请稍后重试", "This design is being built. Try again when it finishes.");
      const branch = await call("fork_project", { projectId: source.id, path: args.path, title: args.title }, signal);
      return ensureSession(branch);
    }
    if (method === "close_design") {
      const project = await call("get", { projectId: args.projectId });
      if (designBusy(project)) throw localizedError("当前设计正在构建，请稍后重试", "This design is being built. Try again when it finishes.");
      const result = await call("close_design", args);
      for (const sessionId of project.sessions) { bySession.delete(sessionId); lastError.delete(sessionId); }
      return result;
    }
    if (method === "status") {
      const p = await call("get", { projectId: args.projectId });
      await alignDirectory(p, signal);
      const current = [...jobs].filter(job => job.projectId === p.id && job.modelFile === p.modelFile);
      const userJob = current.some(job => job.actor === "user");
      const agentRunning = !!p.activeSessionId && (ctx.agents.get(p.activeSessionId)?.status === "running" ||
        current.some(job => job.contextId === "agent:" + p.activeSessionId));
      const error = lastError.get(p.activeSessionId);
      const render = renderRequests.entries().find(([, job]) => job.projectId === p.id);
      return {
        head: p.head,
        models: p.models,
        modelVersion: p.modelVersion, viewVersion: p.viewVersion,
        parameterPanelId: p.parameterPanel?.id || null,
        operationActor: userJob ? "user" : agentRunning ? "agent" : null,
        workspaceDirectory: p.workspaceDirectory,
        modelFile: p.modelFile,
        title: p.title,
        activeSessionId: p.activeSessionId,
        renderRequest: render && { id: render[0], views: render[1].views, timeoutMs: Math.max(0, render[1].deadline - Date.now()) },
        progress: await call("process_state", { projectId: p.id, modelFile: p.modelFile }),
        projects: (await call("list")).map(project => ({ ...project, running: designBusy(project) })),
        running: agentRunning,
        working: designBusy(p),
        error: error?.message || null,
        errorDetail: error?.localized,
      };
    }
    if (method === "cancel") {
      const project = await call("get", { projectId: args.projectId });
      if (args.actor === "user" && args.modelFile !== project.modelFile) return { cancelled: false };
      if (args.actor !== "user" && !project.sessions.includes(args.sessionId))
        throw localizedError("会话不属于当前设计", "Session does not belong to this design");
      for (const job of jobs) {
        if (job.projectId !== project.id) continue;
        if (args.actor === "user" ? job.actor === "user" && job.modelFile === args.modelFile :
            job.contextId === "agent:" + args.sessionId) job.controller.abort();
      }
      if (args.actor !== "user" && ctx.agents.get(args.sessionId)?.status === "running")
        await ctx.sessionController.cancel({ sessionId: args.sessionId });
      return { cancelled: true };
    }
    if (!clientMethods.has(method))
      throw Object.assign(localizedError("不支持的操作", "Unsupported operation"), { status: 404 });
    const result = await call(method, { ...args, contextId: undefined, fromWorkbench: true,
      preserveSelection: method !== "workspace" }, signal);
    if (method === "get") { const project = await ensureSession(result); await alignDirectory(project, signal); return project; }
    return result;
  }
  function route(path, methods, fetch) {
    ctx.effect(
      () =>
        ctx.connection.fetch.register({
          path,
          methods,
          requestBody: "buffered",
          fetch: async (request) => {
            try {
              if (disposed) throw Object.assign(localizedError("插件已卸载", "The plugin has been unloaded"), { status: 503 });
              return await fetch(request);
            } catch (error) {
              const message = String(error.message || error);
              return json(
                { error: message, code: errorKey(message), details: error.details, localized: error.localized },
                error.status || 400,
              );
            }
          },
        }),
      `minicad: ${path}`,
    );
  }
  route("/api/minicad/rpc", ["POST"], async (request) => {
    const body = await request.text();
    if (body.length > 29 * 1024 * 1024)
      throw Object.assign(localizedError("请求过大", "The request exceeds the size limit"), { status: 413 });
    const { method, params = {} } = JSON.parse(body);
    return json(await rpc(method, params, request.signal));
  });
  route("/api/minicad/workbench.js", ["GET"], async () => new Response(
    await readFile(new URL("../../lib/workbench.mjs", import.meta.url)),
    { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" } },
  ));
  route("/api/minicad/render-worker.js", ["GET"], async () => new Response(
    await readFile(new URL("../../lib/render-worker.js", import.meta.url)),
    { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" } },
  ));
  route("/api/minicad/preview", ["GET"], async (request) => {
    const { projectId, modelFile, revision } = Object.fromEntries(new URL(request.url).searchParams);
    const preview = await call("preview_file", { projectId, modelFile, revision: Number(revision), fromWorkbench: true }, request.signal);
    return new Response(Readable.toWeb(createReadStream(preview.path, { signal: request.signal })), { headers: {
      "content-type": "application/octet-stream", "content-length": String(preview.byteLength), "cache-control": "no-store",
    } });
  });
  route("/api/minicad/render", ["GET", "POST"], async request => {
    const id = new URL(request.url).searchParams.get("id");
    const job = renderRequests.get(id);
    if (!job || job.pending.aborted) return new Response(null, { status: 404 });
    if (request.method === "GET") {
      const { path, byteLength } = job.preview;
      const signal = AbortSignal.any([request.signal, job.pending]);
      return new Response(Readable.toWeb(createReadStream(path, { signal })), { headers: {
        "content-type": "application/octet-stream", "content-length": String(byteLength), "cache-control": "no-store",
      } });
    }
    const mediaType = request.headers.get("content-type");
    const form = mediaType?.startsWith("multipart/form-data;") ? await request.formData() : null;
    const error = form?.get("error");
    const files = job.views.map(view => form?.get(view));
    if (files.some(file => !(file instanceof Blob) || file.type !== "image/png" || !file.size))
      job.reject(localizedError("工作台拍照失败", "The workbench could not capture the model", typeof error === "string" ? ` (${error})` : ""));
    else if (files.some(file => file.size > job.limits.maxImageBytes)
      || files.reduce((sum, file) => sum + file.size, 0) > job.limits.maxMessageImageBytes)
      job.reject(localizedError("照片超过 DSH 图片大小限制", "The photos exceed the DSH image size limit"));
    else
      job.resolve(await Promise.all(files.map(async (file, index) => ({
        view: job.views[index], data: new Uint8Array(await file.arrayBuffer()),
      }))));
    return new Response(null, { status: 204 });
  });
  route("/api/minicad/checkpoint", ["GET"], async (request) => {
    const params = Object.fromEntries(new URL(request.url).searchParams);
    const preview = await call("checkpoint_file", { ...params, fromWorkbench: true }, request.signal);
    return new Response(Readable.toWeb(createReadStream(preview.path, { signal: request.signal })), { headers: {
      "content-type": "application/octet-stream", "content-length": String(preview.byteLength), "cache-control": "no-store",
    } });
  });
  route("/api/minicad/download", ["GET"], async (request) => {
    const params = Object.fromEntries(new URL(request.url).searchParams);
    const result = await call(
      "export",
      { ...params, revision: Number(params.revision), fromWorkbench: true },
      request.signal,
    );
    return new Response(Buffer.from(result.data, "base64"), {
      headers: {
        "content-type": result.mediaType,
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(result.name)}`,
        "cache-control": "no-store",
      },
    });
  });
  route("/api/minicad/reference", ["GET"], async (request) => {
    const params = Object.fromEntries(new URL(request.url).searchParams);
    const result = await call("reference_file", params, request.signal);
    return new Response(Buffer.from(result.data, "base64"), { headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(result.name)}`,
      "cache-control": "no-store",
    } });
  });
}
