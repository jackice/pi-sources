// P0 探针：验证 tool_result details 的持久化、分支归属、压缩行为与来源采集契约。
// 仅用于 P0 证据采集，不进入发布包。
import { appendFileSync, lstatSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

type Observation = {
  kind: "web" | "github" | "document" | "mcp" | "memory";
  uri: string;
  title?: string;
  evidence: "discovered" | "accessed" | "cited";
  locator?: string;
  adapter: string;
};

type Envelope = {
  version: 1;
  observations: Observation[];
};

const logPath = process.env.P0_LOG;
const emitEnvelope = process.env.P0_NO_ENVELOPE !== "1";
function log(event: Record<string, unknown>): void {
  if (!logPath) return;
  appendFileSync(logPath, `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part): part is { type: string; text: string } => {
      return isPlainObject(part) && part.type === "text" && typeof part.text === "string";
    })
    .map((part) => part.text)
    .join("\n");
}

type ReadBinding = {
  absolutePath: string;
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
};

const readBindings = new Map<string, ReadBinding>();

function insideCwd(cwd: string, target: string): boolean {
  const rel = relative(cwd, target);
  return rel.length > 0 && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
}

function isSecretPath(target: string): boolean {
  const segments = target.split(sep);
  return segments.some((segment) => {
    const name = segment.toLowerCase();
    return (
      name === ".env" ||
      name.startsWith(".env.") ||
      name === ".ssh" ||
      name === ".aws" ||
      name === ".gnupg" ||
      name === "credentials" ||
      name === "credentials.json" ||
      name.includes("secret") ||
      name.includes("token")
    );
  });
}

function bindRead(toolCallId: string, rawPath: unknown, cwd: string): ReadBinding | undefined {
  if (typeof rawPath !== "string" || rawPath.length === 0) return undefined;
  try {
    const requested = resolve(cwd, rawPath);
    const linkInfo = lstatSync(requested);
    if (linkInfo.isSymbolicLink()) {
      log({ event: "read_rejected", toolCallId, reason: "symlink", path: rawPath });
      return undefined;
    }
    const absolutePath = realpathSync(requested);
    if (!insideCwd(cwd, absolutePath)) {
      log({ event: "read_rejected", toolCallId, reason: "outside_cwd", path: rawPath, absolutePath });
      return undefined;
    }
    if (isSecretPath(absolutePath)) {
      log({ event: "read_rejected", toolCallId, reason: "secret_path", path: rawPath });
      return undefined;
    }
    const info = lstatSync(absolutePath);
    if (!info.isFile()) {
      log({ event: "read_rejected", toolCallId, reason: "not_regular_file", path: rawPath });
      return undefined;
    }
    if (!/\.(md|mdx|markdown)$/i.test(absolutePath)) {
      log({ event: "read_skipped", toolCallId, reason: "not_markdown", path: rawPath });
      return undefined;
    }
    const binding: ReadBinding = {
      absolutePath,
      dev: info.dev,
      ino: info.ino,
      size: info.size,
      mtimeMs: info.mtimeMs,
    };
    readBindings.set(toolCallId, binding);
    return binding;
  } catch (error) {
    log({ event: "read_rejected", toolCallId, reason: "fs_error", message: String(error) });
    return undefined;
  }
}

function confirmedRead(toolCallId: string): ReadBinding | undefined {
  const binding = readBindings.get(toolCallId);
  readBindings.delete(toolCallId);
  if (!binding) return undefined;
  try {
    const info = lstatSync(binding.absolutePath);
    if (
      info.isSymbolicLink() ||
      info.dev !== binding.dev ||
      info.ino !== binding.ino ||
      info.size !== binding.size ||
      info.mtimeMs !== binding.mtimeMs
    ) {
      log({ event: "read_rejected", toolCallId, reason: "target_changed" });
      return undefined;
    }
    return binding;
  } catch (error) {
    log({ event: "read_rejected", toolCallId, reason: "fs_error_after", message: String(error) });
    return undefined;
  }
}

const SHELL_META = /[;|&$`><\n\r]/;
const WRAPPER_PATTERN = /(?:^|\s)(?:\S*\/)?pi-sources-surf(?:\.mjs)?\s+(read|locate)(?:\s+(\S+))?(?:\s+--session\s+(\S+))?/;

function parseSurfCommand(command: unknown): { mode: string; url?: string } | undefined {
  if (typeof command !== "string") return undefined;
  if (SHELL_META.test(command)) return undefined;
  const match = WRAPPER_PATTERN.exec(command);
  if (!match) return undefined;
  const mode = match[1];
  const url = match[2];
  if (mode !== "read" && mode !== "locate") return undefined;
  if (url !== undefined && !/^https?:\/\//i.test(url)) return undefined;
  return url === undefined ? { mode } : { mode, url };
}

function parseSurfOutput(content: unknown): Record<string, unknown> | undefined {
  const text = textOf(content).trim();
  const start = text.indexOf("{");
  if (start < 0) return undefined;
  for (const line of text.slice(start).split("\n")) {
    const candidate = line.trim();
    if (!candidate.startsWith("{")) continue;
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (isPlainObject(parsed) && parsed.piSourcesSurf === 1) return parsed;
    } catch {
      // 继续尝试下一行。
    }
  }
  return undefined;
}

function mergeEnvelope(details: unknown): Record<string, unknown> | undefined {
  if (details === undefined) return { "pi-sources": { version: 1, observations: [] } satisfies Envelope };
  if (!isPlainObject(details)) {
    log({ event: "details_skipped", reason: "not_plain_object" });
    return undefined;
  }
  if (details["pi-sources"] !== undefined) {
    log({ event: "details_skipped", reason: "duplicate_namespace" });
    return undefined;
  }
  return { ...details, "pi-sources": { version: 1, observations: [] } satisfies Envelope };
}

export default function (pi: ExtensionAPI): void {
  pi.on("session_start", (event, ctx) => {
    log({
      event: "session_start",
      reason: event.reason,
      mode: ctx.mode,
      sessionFile: ctx.sessionManager.getSessionFile(),
      leafId: ctx.sessionManager.getLeafId(),
      entries: ctx.sessionManager.getEntries().length,
      branch: ctx.sessionManager.getBranch().length,
      cwd: ctx.cwd,
    });
  });

  pi.on("tool_call", (event, ctx) => {
    if (event.toolName === "read") {
      const input = event.input as { path?: unknown; offset?: unknown; limit?: unknown };
      const binding = bindRead(event.toolCallId, input.path, ctx.cwd);
      log({
        event: "tool_call",
        toolName: event.toolName,
        toolCallId: event.toolCallId,
        input,
        readBound: binding !== undefined,
      });
      return;
    }
    if (event.toolName === "bash") {
      const input = event.input as { command?: unknown };
      log({
        event: "tool_call",
        toolName: event.toolName,
        toolCallId: event.toolCallId,
        surf: parseSurfCommand(input.command),
      });
    }
  });

  pi.on("tool_result", (event) => {
    if (event.isError) {
      readBindings.delete(event.toolCallId);
      log({ event: "tool_result_error", toolName: event.toolName, toolCallId: event.toolCallId });
      return;
    }
    const observations: Observation[] = [];
    if (event.toolName === "read") {
      const binding = confirmedRead(event.toolCallId);
      if (binding) {
        const input = event.input as { offset?: unknown; limit?: unknown };
        const offset = typeof input.offset === "number" ? input.offset : undefined;
        const limit = typeof input.limit === "number" ? input.limit : undefined;
        const locator =
          offset === undefined
            ? undefined
            : limit === undefined
              ? `line:${offset}`
              : `line:${offset}-${offset + limit - 1}`;
        observations.push({
          kind: "document",
          uri: pathToFileURL(binding.absolutePath).href,
          evidence: "accessed",
          adapter: "document",
          ...(locator ? { locator } : {}),
        });
      }
    } else if (event.toolName === "bash") {
      const input = event.input as { command?: unknown };
      const surf = parseSurfCommand(input.command);
      const output = parseSurfOutput(event.content);
      if (surf && output && output.ok === true && isPlainObject(output.data)) {
        const data = output.data;
        const url = data.url;
        const title = data.title;
        const content = data.content;
        const status = data.contentStatus;
        if (typeof url === "string" && /^https?:\/\//i.test(url)) {
          if (surf.mode === "locate") {
            observations.push({
              kind: "web",
              uri: url,
              evidence: "discovered",
              adapter: "surf",
              ...(typeof title === "string" ? { title } : {}),
            });
          } else if (status === "ready" && typeof content === "string" && content.trim().length > 0) {
            observations.push({
              kind: "web",
              uri: url,
              evidence: "accessed",
              adapter: "surf",
              ...(typeof title === "string" ? { title } : {}),
            });
          }
        }
      }
    }
    log({
      event: "tool_result",
      toolName: event.toolName,
      toolCallId: event.toolCallId,
      observationCount: observations.length,
      observations,
      detailsKeys: isPlainObject(event.details) ? Object.keys(event.details) : null,
    });
    if (!emitEnvelope) return;
    const merged = mergeEnvelope(event.details);
    if (!merged) return;
    const envelope = merged["pi-sources"] as Envelope;
    envelope.observations.push(...observations);
    return { details: merged };
  });

  pi.on("turn_end", (event, ctx) => {
    log({
      event: "turn_end",
      turnIndex: event.turnIndex,
      outcome: event.outcome,
      messageEntryId: event.messageEntryId,
      toolResultEntryIds: event.toolResultEntryIds,
      leafId: ctx.sessionManager.getLeafId(),
      branchIds: ctx.sessionManager.getBranch().map((entry) => entry.id),
    });
  });

  pi.on("session_compact", (event, ctx) => {
    log({
      event: "session_compact",
      reason: event.reason,
      leafId: ctx.sessionManager.getLeafId(),
      entries: ctx.sessionManager.getEntries().length,
      branch: ctx.sessionManager.getBranch().length,
    });
  });

  pi.on("session_shutdown", (event, ctx) => {
    log({ event: "session_shutdown", reason: event.reason, leafId: ctx.sessionManager.getLeafId() });
  });

  pi.registerCommand("p0-navigate", {
    description: "P0: navigate to an entry",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const targetId = args.trim();
      const result = await ctx.navigateTree(targetId, { summarize: false });
      log({
        event: "p0_navigate",
        targetId,
        cancelled: result.cancelled,
        leafId: ctx.sessionManager.getLeafId(),
        branchIds: ctx.sessionManager.getBranch().map((entry) => entry.id),
      });
    },
  });

  pi.registerCommand("p0-goto-prompt", {
    description: "P0: navigate to an entry and send a prompt",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const match = /^(\S+)\s+([\s\S]*)$/.exec(args.trim());
      if (!match) return;
      const targetId = match[1];
      if (!targetId) return;
      const text = (match[2] ?? "").trim();
      const result = await ctx.navigateTree(targetId, { summarize: false });
      log({
        event: "p0_goto_prompt",
        targetId,
        cancelled: result.cancelled,
        leafId: ctx.sessionManager.getLeafId(),
        branchIds: ctx.sessionManager.getBranch().map((entry) => entry.id),
      });
      if (!result.cancelled && text.length > 0) {
        pi.sendUserMessage(text);
      }
    },
  });

  pi.registerCommand("p0-compact", {
    description: "P0: compact the session",
    handler: async (_args: string, ctx: ExtensionCommandContext) => {
      const result = await ctx.compact();
      log({
        event: "p0_compact",
        result: JSON.stringify(result),
        leafId: ctx.sessionManager.getLeafId(),
        entries: ctx.sessionManager.getEntries().length,
        branch: ctx.sessionManager.getBranch().map((entry) => entry.id),
      });
    },
  });
}
