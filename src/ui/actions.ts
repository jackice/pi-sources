import { execFile, spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { createReadBinding } from "../pi/read-binding.js";

const execFileAsync = promisify(execFile);

export type ActionResult = { ok: true } | { ok: false; reason: string };

export function isOpenableUri(uri: string): boolean {
  try {
    const url = new URL(uri);
    return url.protocol === "http:" || url.protocol === "https:" || url.protocol === "file:";
  } catch {
    return false;
  }
}

export type LocalOpenResult = { ok: true; uri: string } | { ok: false; reason: string };

/** 打开前重新校验 file URI 仍位于当前工作区且仍是允许的普通 Markdown。 */
export function localOpenTarget(uri: string, cwd: string): LocalOpenResult {
  if (!uri.startsWith("file:")) return { ok: false, reason: "not_file_uri" };
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(uri).pathname);
  } catch {
    return { ok: false, reason: "invalid_file_uri" };
  }
  const binding = createReadBinding(pathname, cwd);
  if (!binding.ok) return { ok: false, reason: `local_${binding.reason}` };
  return { ok: true, uri: pathToFileURL(binding.binding.absolutePath).href };
}

/** 只通过 argv 数组启动平台打开器；不支持时返回失败，绝不拼接 shell 字符串。 */
export async function openUri(uri: string): Promise<ActionResult> {
  if (!isOpenableUri(uri)) return { ok: false, reason: "unsupported_protocol" };
  const platform = process.platform;
  if (platform === "darwin") {
    try {
      await execFileAsync("open", [uri], { timeout: 10_000 });
      return { ok: true };
    } catch {
      return { ok: false, reason: "open_failed" };
    }
  }
  if (platform === "linux") {
    try {
      await execFileAsync("xdg-open", [uri], { timeout: 10_000 });
      return { ok: true };
    } catch {
      return { ok: false, reason: "open_failed" };
    }
  }
  return { ok: false, reason: "unsupported_platform" };
}

/** 复制到剪贴板：argv + stdin，无 shell；不支持时明确失败。 */
export async function copyText(text: string): Promise<ActionResult> {
  const candidates: Array<{ command: string; args: string[] }> =
    process.platform === "darwin"
      ? [{ command: "pbcopy", args: [] }]
      : process.platform === "linux"
        ? [
            { command: "wl-copy", args: [] },
            { command: "xclip", args: ["-selection", "clipboard"] },
          ]
        : [];
  for (const candidate of candidates) {
    try {
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      const child = spawn(candidate.command, candidate.args, { stdio: ["pipe", "ignore", "ignore"] });
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error("clipboard timeout"));
      }, 10_000);
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`clipboard exited ${code}`));
      });
      child.stdin?.end(text);
      await promise;
      return { ok: true };
    } catch {
      // 尝试下一个平台工具。
    }
  }
  return { ok: false, reason: "clipboard_unavailable" };
}
