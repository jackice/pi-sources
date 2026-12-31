import { constants, lstatSync, realpathSync, type Stats } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { isControlledPastePath } from "../adapters/paste.js";
import type { SourcesState } from "../core/types.js";

export interface ReadBinding {
  absolutePath: string;
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
}

export interface PasteReadBinding extends ReadBinding {
  channel: "paste";
  sha256: string;
  agentDir: string;
  sessionId?: string;
  leafId?: string | null;
}

export interface PasteReadOptions {
  agentDir: string;
  state: SourcesState;
  sessionId?: string;
  leafId?: string | null;
}

export type PasteReadBindingFailure =
  | "invalid_path"
  | "outside_root"
  | "not_attached"
  | "symlink"
  | "not_regular_file"
  | "not_markdown"
  | "too_large"
  | "missing"
  | "changed"
  | "fs_error";

export type PasteReadBindingResult =
  | { ok: true; binding: PasteReadBinding }
  | { ok: false; reason: PasteReadBindingFailure };

export type ReadBindingFailure =
  | "invalid_path"
  | "symlink"
  | "outside_cwd"
  | "secret_path"
  | "not_regular_file"
  | "not_markdown"
  | "fs_error";

export type ReadBindingResult = { ok: true; binding: ReadBinding } | { ok: false; reason: ReadBindingFailure };

const SECRET_NAMES: Readonly<Record<string, true>> = {
  ".env": true,
  ".ssh": true,
  ".aws": true,
  ".gnupg": true,
  "credentials": true,
  "credentials.json": true,
};

export function isInsideDirectory(directory: string, target: string): boolean {
  const rel = relative(directory, target);
  return rel.length > 0 && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function hasSymlinkComponent(cwd: string, target: string): boolean {
  const rel = relative(cwd, target);
  if (rel.length === 0) return false;
  let cursor = cwd;
  for (const segment of rel.split(sep)) {
    cursor = join(cursor, segment);
    if (lstatSync(cursor).isSymbolicLink()) return true;
  }
  return false;
}

function isSecretPath(target: string): boolean {
  return target.split(sep).some((segment) => {
    const name = segment.toLowerCase();
    return SECRET_NAMES[name] === true || name.startsWith(".env.") || name.includes("secret") || name.includes("token");
  });
}

/**
 * 在读取执行前绑定实际目标：解析 cwd 内路径，拒绝 symlink、越界、秘密文件与非 Markdown。
 * 校验失败即不产生来源，不能等到读取结束后再猜测目标。
 */
export function createReadBinding(rawPath: unknown, cwd: string): ReadBindingResult {
  if (typeof rawPath !== "string" || rawPath.length === 0) return { ok: false, reason: "invalid_path" };
  let requested: string;
  try {
    requested = resolve(cwd, rawPath);
  } catch {
    return { ok: false, reason: "invalid_path" };
  }
  try {
    if (lstatSync(requested).isSymbolicLink() || hasSymlinkComponent(cwd, requested)) {
      return { ok: false, reason: "symlink" };
    }
    // cwd 本身可能位于 symlink 路径下；按真实根比较，避免把合法文件判成越界。
    const realCwd = realpathSync.native(cwd);
    const absolutePath = realpathSync.native(requested);
    if (!isInsideDirectory(realCwd, absolutePath)) return { ok: false, reason: "outside_cwd" };
    if (isSecretPath(absolutePath)) return { ok: false, reason: "secret_path" };
    const info = lstatSync(absolutePath);
    if (!info.isFile()) return { ok: false, reason: "not_regular_file" };
    if (!/\.(md|mdx|markdown)$/i.test(absolutePath)) return { ok: false, reason: "not_markdown" };
    return {
      ok: true,
      binding: {
        absolutePath,
        dev: info.dev,
        ino: info.ino,
        size: info.size,
        mtimeMs: info.mtimeMs,
      },
    };
  } catch {
    return { ok: false, reason: "fs_error" };
  }
}

/**
 * 读取成功后再次校验同一目标未发生变化（symlink、inode、大小、mtime）。
 * 通过后才允许写入 accessed observation。
 */
export function confirmReadBinding(binding: ReadBinding): boolean {
  try {
    const info = lstatSync(binding.absolutePath);
    return (
      !info.isSymbolicLink() &&
      info.dev === binding.dev &&
      info.ino === binding.ino &&
      info.size === binding.size &&
      info.mtimeMs === binding.mtimeMs
    );
  } catch {
    return false;
  }
}

const PASTE_MAX_BYTES = 8 * 1024 * 1024;
const HASH_CHUNK_BYTES = 64 * 1024;

interface BoundedHash {
  sha256: string;
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
}

async function hashFileBounded(path: string): Promise<BoundedHash | undefined> {
  let handle: FileHandle | undefined;
  try {
    const before = await lstat(path);
    if (before.isSymbolicLink() || !before.isFile() || before.size <= 0 || before.size > PASTE_MAX_BYTES) return undefined;
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const info = await handle.stat();
    if (!info.isFile() || info.size <= 0 || info.size > PASTE_MAX_BYTES ||
        info.dev !== before.dev || info.ino !== before.ino || info.size !== before.size || info.mtimeMs !== before.mtimeMs) {
      return undefined;
    }
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
    let position = 0;
    while (position < info.size) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, info.size - position), position);
      if (bytesRead === 0) return undefined;
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    const after = await handle.stat();
    if (after.dev !== info.dev || after.ino !== info.ino || after.size !== info.size || after.mtimeMs !== info.mtimeMs) {
      return undefined;
    }
    return {
      sha256: hash.digest("hex"),
      dev: info.dev,
      ino: info.ino,
      size: info.size,
      mtimeMs: info.mtimeMs,
    };
  } catch {
    return undefined;
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }
}

async function verifyControlledPastePath(
  agentDir: string,
  target: string,
  id: string,
): Promise<"ok" | "symlink" | "missing" | "not_regular_file" | "outside_root" | "fs_error"> {
  const root = resolve(agentDir);
  const pasteRoot = join(root, "attachments", "pastes");
  if (!isControlledPastePath(target, pasteRoot, id)) return "outside_root";
  try {
    let cursor = await realpath(root);
    let info = await lstat(cursor);
    if (info.isSymbolicLink() || !info.isDirectory()) return "symlink";
    const rel = relative(root, target);
    const segments = rel.split(sep);
    for (let index = 0; index < segments.length; index += 1) {
      cursor = join(cursor, segments[index]!);
      info = await lstat(cursor);
      if (info.isSymbolicLink()) return "symlink";
      if (index === segments.length - 1 ? !info.isFile() : !info.isDirectory()) {
        return index === segments.length - 1 ? "not_regular_file" : "fs_error";
      }
    }
    if (await realpath(target) !== cursor) return "symlink";
    return "ok";
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return "missing";
    return "fs_error";
  }
}

/**
 * 仅接受当前分支已验证 document 附件记录中的确切路径，要求位于 pasteRoot 的两层受控目录，
 * 拒绝 symlink、目录、非 .md、超大文件与哈希不一致。读取使用有界异步分块哈希。
 */
export async function createPasteReadBinding(
  rawPath: unknown,
  options: PasteReadOptions,
): Promise<PasteReadBindingResult> {
  if (typeof rawPath !== "string" || rawPath.length === 0 || !isAbsolute(rawPath) || normalize(rawPath) !== rawPath) {
    return { ok: false, reason: "invalid_path" };
  }
  if (!rawPath.endsWith(".md")) return { ok: false, reason: "not_markdown" };
  let uri: string;
  try {
    uri = pathToFileURL(rawPath).href;
  } catch {
    return { ok: false, reason: "invalid_path" };
  }
  let record:
    | { readonly uri: string; readonly localAttachment?: { readonly sha256: string; readonly bytes: number; readonly lines: number } }
    | undefined;
  for (const candidate of options.state.records.values()) {
    if (candidate.uri === uri && candidate.kind === "document" && candidate.localAttachment) {
      record = candidate;
      break;
    }
  }
  if (!record?.localAttachment) return { ok: false, reason: "not_attached" };
  const id = basename(rawPath).slice(0, -3);
  const agentRoot = resolve(options.agentDir);
  if (!isControlledPastePath(rawPath, join(agentRoot, "attachments", "pastes"), id)) {
    return { ok: false, reason: "outside_root" };
  }
  if (record.localAttachment.bytes <= 0 || record.localAttachment.bytes > PASTE_MAX_BYTES) {
    return { ok: false, reason: "too_large" };
  }
  const pathState = await verifyControlledPastePath(agentRoot, rawPath, id);
  if (pathState !== "ok") return { ok: false, reason: pathState };
  let info: Stats;
  try {
    info = await lstat(rawPath);
  } catch (error) {
    return {
      ok: false,
      reason: error && typeof error === "object" && "code" in error && error.code === "ENOENT" ? "missing" : "fs_error",
    };
  }
  if (!info.isFile()) return { ok: false, reason: "not_regular_file" };
  if (info.size > PASTE_MAX_BYTES) return { ok: false, reason: "too_large" };
  if (info.size !== record.localAttachment.bytes) return { ok: false, reason: "changed" };
  const hashed = await hashFileBounded(rawPath);
  if (!hashed) return { ok: false, reason: "changed" };
  if (hashed.sha256 !== record.localAttachment.sha256) return { ok: false, reason: "changed" };
  const verified = await verifyControlledPastePath(agentRoot, rawPath, id);
  if (verified !== "ok") return { ok: false, reason: verified };
  if (await lstat(rawPath).then((latest) =>
    latest.isSymbolicLink() || !latest.isFile() || latest.dev !== hashed.dev || latest.ino !== hashed.ino ||
    latest.size !== hashed.size || latest.mtimeMs !== hashed.mtimeMs, () => true)) {
    return { ok: false, reason: "changed" };
  }
  return {
    ok: true,
    binding: {
      channel: "paste",
      agentDir: agentRoot,
      absolutePath: rawPath,
      dev: hashed.dev,
      ino: hashed.ino,
      size: hashed.size,
      mtimeMs: hashed.mtimeMs,
      sha256: hashed.sha256,
      ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
      ...(options.leafId === undefined ? {} : { leafId: options.leafId }),
    },
  };
}

/** 读取成功后再次核对受控路径、inode/大小/mtime 与 sha256；任一变化都不产生 accessed。 */
export async function confirmPasteReadBinding(binding: PasteReadBinding): Promise<boolean> {
  try {
    const id = basename(binding.absolutePath).slice(0, -3);
    if (await verifyControlledPastePath(binding.agentDir, binding.absolutePath, id) !== "ok") return false;
    const info = await lstat(binding.absolutePath);
    if (info.isSymbolicLink() || !info.isFile()) return false;
    if (info.dev !== binding.dev || info.ino !== binding.ino || info.size !== binding.size || info.mtimeMs !== binding.mtimeMs) {
      return false;
    }
    const hashed = await hashFileBounded(binding.absolutePath);
    if (hashed === undefined || hashed.sha256 !== binding.sha256 ||
        hashed.dev !== binding.dev || hashed.ino !== binding.ino ||
        hashed.size !== binding.size || hashed.mtimeMs !== binding.mtimeMs) return false;
    if (await verifyControlledPastePath(binding.agentDir, binding.absolutePath, id) !== "ok") return false;
    const latest = await lstat(binding.absolutePath);
    return !latest.isSymbolicLink() && latest.isFile() && latest.dev === binding.dev &&
      latest.ino === binding.ino && latest.size === binding.size && latest.mtimeMs === binding.mtimeMs;
  } catch {
    return false;
  }
}
