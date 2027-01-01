import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { localizedError } from "../shared/errors.js";

function executable() {
  const configured = process.env.MINICAD_SOLIDCRAFT_CLI?.trim();
  const name = process.platform === "win32" ? "solidcraft-cli.exe" : "solidcraft-cli";
  const file = configured || process.env.PATH?.split(delimiter).filter(isAbsolute)
    .map(folder => join(folder, name)).find(path => existsSync(path));
  if (file && isAbsolute(file) && existsSync(file)) return file;
  throw Object.assign(localizedError("请配置 SolidCraft CLI 可执行文件的绝对路径",
    "Configure an absolute path to the SolidCraft CLI executable"), { code: "SOLIDCRAFT_UNAVAILABLE" });
}

function run(cli, cwd, source, output, parameters) {
  const commands = parameters.map(params => ({ command: "parameters.change", params }));
  commands.push({ command: "document.inspect", params: {} });
  const args = ["run", "-", "--in", source, ...output, "--quiet", "--param-check", "strict", "--results"];
  try {
    const result = execFileSync(cli, args, { input: JSON.stringify({ commands }), encoding: "utf8",
      windowsHide: true, cwd, timeout: 45000, maxBuffer: 16 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"] });
    const doc = JSON.parse(result).at(-1);
    const { units, bodies, sketches, timeline, params } = doc;
    const error = [...timeline, ...params].find(item => item.error);
    if (error) throw new Error(error.name + ": " + error.error);
    return { units, bodies, sketches, timeline: timeline.map(({ ms, ...item }) => item),
      parameters: params.filter(p => !p.model).map(({ name, expression, unit, value }) => ({ name, expression, unit, value })) };
  } catch (error) {
    const reason = String(error.stderr || error.message).trim().slice(0, 1200);
    throw Object.assign(localizedError("SolidCraft 重建失败", "SolidCraft rebuild failed", ": " + reason),
      { code: "SOLIDCRAFT_FAILED" });
  }
}

function history(document) {
  return { parameters: document.parameters, timeline: document.timeline.map(({ id, name, type, suppressed, rolled_back }) =>
    ({ id, name, type, suppressed, rolled_back })), sketches: document.sketches.map(({ id, name, curves }) => ({ id, name, curves })) };
}

export function solidcraft(data, parameters) {
  const cli = executable();
  const cwd = mkdtempSync(join(tmpdir(), "minicad-solidcraft-"));
  try {
    writeFileSync(join(cwd, "input.sc"), data);
    const saved = parameters.length ? run(cli, cwd, "input.sc", ["--save", "edited.sc"], parameters) : null;
    const source = saved ? "edited.sc" : "input.sc";
    const document = run(cli, cwd, source, ["--out", "model.step"], []);
    if (saved && !isDeepStrictEqual(history(saved), history(document)))
      throw localizedError("SolidCraft 重开后参数或特征不一致", "SolidCraft parameters or history changed after reopening");
    return { document, native: saved ? readFileSync(join(cwd, source)) : data, step: readFileSync(join(cwd, "model.step")) };
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}
