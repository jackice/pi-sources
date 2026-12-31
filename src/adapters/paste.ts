import { basename, isAbsolute, normalize, relative, sep } from "node:path";
import { LIMITS } from "../core/types.js";

export const PASTE_CUSTOM_TYPE = "pi-prompt.pastes";

export interface PasteFileItemV1 {
  readonly id: string;
  readonly path: string;
  readonly title: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly lines: number;
  readonly reference: string;
}

export interface PasteAttachmentEntryV1 {
  readonly version: 1;
  readonly userEntryId: string;
  readonly files: readonly PasteFileItemV1[];
}

const SAFE_USER_ENTRY_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const UNSAFE_PATH = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const REFERENCE = /^\[Local attachment: paste-([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.md; read path: ("(?:\\.|[^"\\])*")\]$/;
const PASTE_STORE_PATH = /(?:^|[\\/])attachments[\\/]pastes[\\/]([0-9a-f]{64})[\\/][0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.md$/;
const PASTE_ROOT_HASH = /^[0-9a-f]{64}$/;
const MAX_ENTRY_BYTES = 64 * 1024;
const MAX_FILES = 32;
const MAX_TITLE_BYTES = 256;
const MAX_PATH_BYTES = LIMITS.filePathBytes;
const MAX_REFERENCE_BYTES = 4096;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_LINES = 16 * 1024 * 1024;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const allowed = new Set(keys);
  return Object.keys(value).every((key) => allowed.has(key));
}

function validPasteId(value: unknown): value is string {
  return typeof value === "string" && UUID_V4.test(value);
}

function isSafePastePath(path: unknown): path is string {
  return typeof path === "string" &&
    path.length > 0 &&
    isAbsolute(path) &&
    normalize(path) === path &&
    !UNSAFE_PATH.test(path) &&
    Buffer.byteLength(path, "utf8") <= MAX_PATH_BYTES;
}

function validTitle(value: unknown): value is string {
  if (typeof value !== "string" || value.trim().length === 0) return false;
  if (Buffer.byteLength(value, "utf8") > MAX_TITLE_BYTES) return false;
  return !CONTROL.test(value) && !BIDI.test(value);
}

export function serializePasteReference(id: string, path: string): string {
  if (!validPasteId(id)) throw new RangeError("Invalid paste id");
  if (!isSafePastePath(path)) throw new RangeError("Invalid paste path");
  return `[Local attachment: paste-${id}.md; read path: ${JSON.stringify(path)}]`;
}

export interface ParsedPasteReference {
  readonly id: string;
  readonly path: string;
}

export function parsePasteReference(value: unknown): ParsedPasteReference | undefined {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > MAX_REFERENCE_BYTES) return undefined;
  const match = REFERENCE.exec(value);
  if (!match) return undefined;
  const id = match[1]!;
  let path: unknown;
  try {
    path = JSON.parse(match[2]!);
  } catch {
    return undefined;
  }
  if (!isSafePastePath(path) || basename(path) !== `${id}.md`) return undefined;
  try {
    if (serializePasteReference(id, path) !== value) return undefined;
  } catch {
    return undefined;
  }
  return { id, path };
}

function validItem(value: unknown): PasteFileItemV1 | undefined {
  if (!isPlainRecord(value)) return undefined;
  if (!hasOnlyKeys(value, ["id", "path", "title", "sha256", "bytes", "lines", "reference"])) return undefined;
  if (!validPasteId(value.id)) return undefined;
  if (!isSafePastePath(value.path) || basename(value.path) !== `${value.id}.md`) return undefined;
  if (!PASTE_STORE_PATH.test(value.path)) return undefined;
  if (!validTitle(value.title)) return undefined;
  if (typeof value.sha256 !== "string" || !SHA256.test(value.sha256)) return undefined;
  if (typeof value.bytes !== "number" || !Number.isSafeInteger(value.bytes) ||
      value.bytes < 1 || value.bytes > MAX_FILE_BYTES) return undefined;
  if (typeof value.lines !== "number" || !Number.isSafeInteger(value.lines) ||
      value.lines < 1 || value.lines > MAX_LINES) return undefined;
  if (typeof value.reference !== "string") return undefined;
  const parsed = parsePasteReference(value.reference);
  if (!parsed || parsed.id !== value.id || parsed.path !== value.path) return undefined;
  try {
    if (serializePasteReference(value.id, value.path) !== value.reference) return undefined;
  } catch {
    return undefined;
  }
  return {
    id: value.id,
    path: value.path,
    title: value.title,
    sha256: value.sha256,
    bytes: value.bytes,
    lines: value.lines,
    reference: value.reference,
  };
}

/** 严格校验宿主 custom entry；未知版本或任何畸形字段返回 undefined。 */
export function validatePasteAttachmentEntry(value: unknown): PasteAttachmentEntryV1 | undefined {
  if (!isPlainRecord(value)) return undefined;
  if (!hasOnlyKeys(value, ["version", "userEntryId", "files"])) return undefined;
  if (value.version !== 1) return undefined;
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > MAX_ENTRY_BYTES) return undefined;
  if (typeof value.userEntryId !== "string" || !SAFE_USER_ENTRY_ID.test(value.userEntryId)) return undefined;
  if (!Array.isArray(value.files) || value.files.length === 0 || value.files.length > MAX_FILES) return undefined;
  const ids = new Set<string>();
  const paths = new Set<string>();
  const files: PasteFileItemV1[] = [];
  for (const raw of value.files) {
    const item = validItem(raw);
    if (!item) return undefined;
    if (ids.has(item.id) || paths.has(item.path)) return undefined;
    ids.add(item.id);
    paths.add(item.path);
    files.push(item);
  }
  return { version: 1, userEntryId: value.userEntryId, files };
}

/** 仅依据持久化路径判断是否具有受控粘贴存储形状，不访问文件系统。 */
export function isPasteStorePath(path: unknown): boolean {
  return typeof path === "string" && PASTE_STORE_PATH.test(path);
}

export function pasteStoreSessionHash(path: unknown): string | undefined {
  if (typeof path !== "string") return undefined;
  return PASTE_STORE_PATH.exec(path)?.[1];
}

export function controlledPasteSessionHash(path: unknown, pasteRoot: string): string | undefined {
  if (!isSafePastePath(path) || !isSafePastePath(pasteRoot)) return undefined;
  const rel = relative(pasteRoot, path);
  if (rel.length === 0 || rel.startsWith(`..${sep}`) || rel === "..") return undefined;
  const segments = rel.split(sep);
  if (segments.length !== 2 || !PASTE_ROOT_HASH.test(segments[0] ?? "")) return undefined;
  return segments[0];
}

/** 路径必须位于受控 pasteRoot 的 <64hex>/<uuid>.md 两层结构中。 */
export function isControlledPastePath(path: unknown, pasteRoot: string, id: string): boolean {
  if (typeof path !== "string" || !validPasteId(id) || basename(path) !== `${id}.md`) return false;
  return controlledPasteSessionHash(path, pasteRoot) !== undefined;
}

export function messageTextBlocks(content: unknown): readonly string[] | undefined {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return undefined;
  const blocks: string[] = [];
  for (const block of content) {
    if (!isPlainRecord(block)) continue;
    if (block.type === "text" && typeof block.text === "string") blocks.push(block.text);
  }
  return blocks;
}

export function messageText(content: unknown): string | undefined {
  return messageTextBlocks(content)?.join("");
}
