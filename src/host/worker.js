import { localizedError } from "../shared/errors.js";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Store, KernelRequired } from "../kernel/store.js";
import { ProcessJournal } from "../kernel/process.js";

const localMethods = new Set([
  "list",
  "get",
  "revision_state",
  "relationships",
  "document",
  "read_panel",
  "preview_file",
  "create",
  "by_session",
  "bind",
  "select_session",
  "rename",
  "open_design", "close_design",
  "select_model",
  "restore", "undo", "redo", "set_context",
  "message",
  "api",
  "process_state", "process_history", "checkpoint_file",
]);
const retryableReads = new Set([
  "geometry_annotation",
  "trace",
  "get",
  "preview_file",
  "health",
  "query",
  "measure",
  "check",
  "compare_geometry",
  "inspect_sheet_metal",
  "motion",
]);
const allocationFailure =
  /VirtualAlloc failed|low_level_alloc|out of memory|cannot allocate memory|could not allocate memory|not enough memory/i;
const previewIdleTime = 8000, previewMemoryGrowthLimit = 128 * 1024 ** 2;

function scheduler(limit) {
  let running = 0;
  const waiting = new Set();
  function drain() {
    for (const job of waiting) {
      if (running >= limit) break;
      waiting.delete(job);
      job.signal?.removeEventListener("abort", job.cancel);
      running++;
      job.start().then(job.resolve, job.reject).finally(() => { running--; drain(); });
    }
  }
  return (start, signal) => new Promise((resolve, reject) => {
    const job = { start, signal, resolve, reject, cancel() {
      waiting.delete(job);
      reject(localizedError("操作已取消", "Operation cancelled"));
    } };
    if (signal?.aborted) return job.cancel();
    waiting.add(job);
    signal?.addEventListener("abort", job.cancel, { once: true });
    drain();
  });
}

export function createWorker({
  dataDir = join(
    process.env.DSH_HOME?.trim() || join(homedir(), ".dsh"),
    "storages",
    "minicad",
  ),
  timeout = 120000,
  solidcraftExecutable,
  spawnProcess = spawn,
  concurrency = 2,
} = {}) {
  dataDir = resolve(dataDir);
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new RangeError("Invalid modeling concurrency");
  const background = scheduler(concurrency), interactive = scheduler(1), previews = scheduler(1);
  const children = new Set(), jobs = new Set(), lifetime = new AbortController();
  let stopped = false, previewProcess, sequence = 0;
  const activeRun = params => [...jobs].reverse().find(job => job.projectId === params.projectId && job.progress &&
    (!params.modelFile || job.progress.modelFile === params.modelFile) && (!params.runId || job.progress.runId === params.runId));
  const script = fileURLToPath(
    new URL("../kernel/service.js", import.meta.url),
  );
  function stop(target) {
    if (!target || target.exitCode !== null || target.signalCode)
      return Promise.resolve();
    return new Promise((resolve) => {
      let fallback, killer;
      target.once("close", () => {
        clearTimeout(fallback);
        killer?.kill();
        resolve();
      });
      if (process.platform === "win32") {
        fallback = setTimeout(() => {
          killer?.kill();
          target.kill();
        }, 500);
        try {
          killer = spawnProcess(
            "taskkill",
            ["/PID", String(target.pid), "/T", "/F"],
            {
              windowsHide: true,
              stdio: "ignore",
            },
          );
          killer.once("error", () => target.kill());
        } catch {
          target.kill();
        }
      } else target.kill("SIGTERM");
    });
  }
  function closePreview() {
    if (!previewProcess) return;
    clearTimeout(previewProcess.timer);
    return previewProcess.closing ??= stop(previewProcess.child);
  }
  async function launch(method, params, signal, job, preview) {
    const { directory } = job;
    if (preview && previewProcess && (previewProcess.directory !== directory || previewProcess.closing)) await closePreview();
    return new Promise((resolve, reject) => {
      if (stopped) return reject(localizedError("MiniCAD 已关闭", "MiniCAD is closed"));
      if (signal?.aborted) return reject(localizedError("操作已取消", "Operation cancelled"));
      const id = ++sequence;
      let session = preview && !previewProcess?.closing && previewProcess?.child.exitCode === null ? previewProcess : undefined;
      const child = session?.child ?? spawnProcess(
        process.execPath,
        [script, "--data-dir", dataDir, ...(preview ? ["--preview-session"] : [])],
        {
          windowsHide: true,
          ...(directory ? { cwd: directory } : {}),
          stdio: ["pipe", "pipe", "pipe"],
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1",
            ...(solidcraftExecutable && { MINICAD_SOLIDCRAFT_CLI: solidcraftExecutable }) },
        },
      );
      if (!session) child.stdin.on("error", () => {});
      if (preview && !session) {
        const active = session = previewProcess = { child, directory };
        child.once("close", () => {
          clearTimeout(active.timer);
          if (previewProcess === active) previewProcess = undefined;
        });
      }
      clearTimeout(session?.timer);
      children.add(child);
      let stderr = "",
        response,
        aborted = false,
        timedOut = false;
      const log = (chunk) => {
        stderr = (stderr + chunk).slice(-4000);
      };
      child.stderr.on("data", log);
      const lines = createInterface({ input: child.stdout });
      const abort = () => {
        aborted = true;
        void stop(child);
      };
      const timer = setTimeout(() => {
        timedOut = true;
        void stop(child);
      }, timeout);
      signal?.addEventListener("abort", abort, { once: true });
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        child.stderr.off("data", log);
        child.off("close", finish);
        child.off("error", fail);
        lines.close();
        children.delete(child);
      };
      lines.on("line", (line) => {
        try {
          const parsed = JSON.parse(line);
          if (parsed.id !== id) return;
          if (parsed.progress) {
            job.progress = parsed.progress;
            job.journal = new ProcessJournal(directory, parsed.progress.modelFile);
            return;
          }
          response = parsed;
        } catch {
        }
        if (session && response && !aborted && !timedOut) {
          session.initialResidentBytes ??= response.residentBytes;
          const memoryGrowth = response.residentBytes - session.initialResidentBytes;
          if (memoryGrowth >= previewMemoryGrowthLimit || allocationFailure.test(response.error ?? "")) closePreview();
          else session.timer = setTimeout(closePreview, previewIdleTime).unref();
          finish(0);
        }
      });
      function fail(error) {
        cleanup();
        reject(
          Object.assign(
            localizedError("无法启动建模服务", "Could not start the modeling process", `: ${error.message}`),
            {
              cause: error,
              retryable: ["ENOMEM", "EAGAIN"].includes(error.code),
            },
          ),
        );
      }
      function finish(code) {
        cleanup();
        if (response && !(session && (aborted || timedOut))) {
          if (response.error)
            reject(
              Object.assign(new Error(response.error), {
                localized: response.localized,
                status: response.status,
                operationIndex: response.operationIndex,
                operation: response.operation,
                code: response.code,
                details: response.details,
                phase: response.phase,
                runId: response.runId,
                validation: response.validation,
                diagnostics: { ...response.diagnostics, stderr: stderr.trim() },
              }),
            );
          else resolve(response.result);
        } else
          reject(
            Object.assign(
              aborted ? localizedError("操作已取消", "Operation cancelled")
                : timedOut ? localizedError("建模服务已退出：操作超时", "The modeling process stopped after a timeout")
                  : localizedError("建模服务已退出", "The modeling process stopped", ` (${code}). ${stderr}`),
              {
                retryable:
                  !aborted && !timedOut && allocationFailure.test(stderr),
              },
            ),
          );
      }
      child.once("close", finish);
      child.once("error", fail);
      const request = JSON.stringify({ id, method, params }) + "\n";
      if (session) child.stdin.write(request);
      else child.stdin.end(request);
    });
  }
  async function call(method, params = {}, callerSignal) {
    if (stopped) throw localizedError("MiniCAD 已关闭", "MiniCAD is closed");
    const signal = callerSignal ? AbortSignal.any([callerSignal, lifetime.signal]) : lifetime.signal;
    if (signal.aborted) throw localizedError("操作已取消", "Operation cancelled");
    const store = new Store(dataDir, { allowKernel: false });
    if (localMethods.has(method)) {
      try { return await store.dispatch(method, params); }
      catch (error) { if (!(error instanceof KernelRequired)) throw error; }
    }
    const preview = ["preview_panel", "scene", "solve_sketch"].includes(method) ||
      method === "execute" && params.fromWorkbench && params.commit === false;
    const schedule = preview ? previews : params.fromWorkbench ? interactive : background;
    return schedule(async () => {
      const location = params.projectId ? await store.dispatch("process_location", params) : null;
      const job = { projectId: params.projectId, directory: location?.directory };
      jobs.add(job);
      try {
        for (let attempt = 0; ; attempt++) {
          try {
            return await launch(method, params, signal, job, preview);
          } catch (error) {
            if (
              attempt ||
              !retryableReads.has(method) ||
              !(error.retryable || ["ENOMEM", "EAGAIN"].includes(error.code)) ||
              stopped ||
              signal?.aborted
            )
              throw error;
            try {
              await delay(250, undefined, { signal });
            } catch {
              throw localizedError("操作已取消", "Operation cancelled");
            }
          }
        }
      } catch (error) {
        if (job.progress) store.exclusive(() => {
          const { journal, progress } = job;
          const run = journal.run(progress.runId);
          if (!["working", "validating"].includes(run.phase)) return;
          const detail = error.localized || error.message;
          if (progress.publishing) journal.finish(run, "preview", { publicationError: detail });
          else journal.finish(run, signal.aborted ? "stopped" : "error", { error: detail });
        });
        throw error;
      } finally {
        jobs.delete(job);
      }
    }, signal);
  }
  return {
    call,
    processState: params => {
      const job = activeRun(params);
      return job ? job.journal.describe(job.journal.run(job.progress.runId)) : null;
    },
    dispose: async () => {
      stopped = true;
      const pending = [...children].map(child => new Promise(resolve => child.once("close", resolve)));
      lifetime.abort();
      if (previewProcess && !children.has(previewProcess.child)) await closePreview();
      await Promise.all(pending);
    },
  };
}
