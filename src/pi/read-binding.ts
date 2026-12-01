import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export interface ReadBinding {
  absolutePath: string;
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
}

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
    const realCwd = realpathSync(cwd);
    const absolutePath = realpathSync(requested);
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
