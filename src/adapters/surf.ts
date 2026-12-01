import { isPlainRecord } from "../core/guards.js";
import { sanitizeTitle } from "../core/normalize.js";
import type { SourceObservationV1 } from "../core/types.js";

const SHELL_META = /[;|&$`><\n\r]/;
const WRAPPER_PATTERN =
  /^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)*(?:node\s+)?(?:\S*\/)?pi-sources-surf(?:\.mjs)?\s+(read|locate)(?:\s+(\S+))?(?:\s+--session\s+(\S+))?$/;

export interface SurfCommand {
  mode: "read" | "locate";
  url?: string;
  session?: string;
}

/** 只接受单个、无 shell 元字符的 wrapper 调用；其他 Bash 命令一律跳过。 */
export function parseSurfCommand(command: unknown): SurfCommand | undefined {
  if (typeof command !== "string" || command.length === 0) return undefined;
  if (SHELL_META.test(command)) return undefined;
  const match = WRAPPER_PATTERN.exec(command.trim());
  if (!match) return undefined;
  const mode = match[1];
  if (mode !== "read" && mode !== "locate") return undefined;
  const url = match[2];
  if (url !== undefined && !/^https?:\/\//i.test(url)) return undefined;
  return {
    mode,
    ...(url === undefined ? {} : { url }),
    ...(match[3] === undefined ? {} : { session: match[3] }),
  };
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (isPlainRecord(part) && part.type === "text" && typeof part.text === "string" ? part.text : ""))
    .join("\n");
}

/** 解析 wrapper 的严格 JSON 行输出；缺失或未知结构返回 undefined。 */
export function parseSurfEnvelope(content: unknown): Record<string, unknown> | undefined {
  const text = textOf(content).trim();
  const start = text.indexOf("{");
  if (start < 0) return undefined;
  for (const line of text.slice(start).split("\n")) {
    const candidate = line.trim();
    if (!candidate.startsWith("{")) continue;
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (isPlainRecord(parsed) && parsed.piSourcesSurf === 1) return parsed;
    } catch {
      // 不完整的行不是 envelope。
    }
  }
  return undefined;
}

const READY_STATES: Readonly<Record<string, true>> = {
  ready: true,
};

export function extractSurfObservation(
  command: SurfCommand | undefined,
  content: unknown,
): SourceObservationV1 | undefined {
  if (!command) return undefined;
  const envelope = parseSurfEnvelope(content);
  if (!envelope || envelope.ok !== true || !isPlainRecord(envelope.data)) return undefined;
  const data = envelope.data;
  const url = data.url;
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return undefined;
  const title = typeof data.title === "string" ? sanitizeTitle(data.title) : undefined;

  if (command.mode === "locate") {
    return {
      kind: "web",
      uri: url,
      evidence: "discovered",
      adapter: "surf",
      ...(title === undefined ? {} : { title }),
    };
  }

  const status = data.contentStatus;
  const body = data.content;
  if (typeof status !== "string" || READY_STATES[status] !== true) return undefined;
  if (typeof body !== "string" || body.trim().length === 0) return undefined;
  return {
    kind: "web",
    uri: url,
    evidence: "accessed",
    adapter: "surf",
    ...(title === undefined ? {} : { title }),
  };
}
