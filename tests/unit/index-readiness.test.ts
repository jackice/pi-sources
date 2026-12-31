import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const hoisted = vi.hoisted(() => {
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  return { gate: gate.promise, release: gate.resolve, started: started.promise, markStarted: started.resolve };
});

vi.mock("../../src/adapters/assistant.js", async () => {
  hoisted.markStarted();
  await hoisted.gate;
  return { extractAssistantLinks: () => [] };
});

import piSourcesExtension from "../../src/index.js";
import type { ProjectionEntry } from "../../src/core/projection.js";

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;

const roots: string[] = [];
const previousConfig = process.env.PI_SOURCES_CONFIG;

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (previousConfig === undefined) delete process.env.PI_SOURCES_CONFIG;
  else process.env.PI_SOURCES_CONFIG = previousConfig;
});

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "pi-sources-readiness-"));
  roots.push(root);
  writeFileSync(join(root, "pi-sources.json"), "{}\n");
  process.env.PI_SOURCES_CONFIG = join(root, "pi-sources.json");
});

function handlersFor(): Map<string, Handler> {
  const handlers = new Map<string, Handler>();
  const pi = {
    on(name: string, handler: Handler) {
      handlers.set(name, handler);
    },
    registerCommand() {},
  } as unknown as ExtensionAPI;
  piSourcesExtension(pi);
  return handlers;
}

function ctxFor(entries: ProjectionEntry[], cwd: string): ExtensionContext {
  const ui = {
    setWidget() {},
    notify() {},
  } as unknown as ExtensionContext["ui"];
  return {
    mode: "tui",
    cwd,
    ui,
    sessionManager: {
      getEntries: () => entries,
      getBranch: () => entries,
      getLeafId: () => entries.at(-1)?.id ?? null,
      getSessionId: () => "session-readiness",
      getEntry: (id: string) => entries.find((entry) => entry.id === id),
    },
  } as unknown as ExtensionContext;
}

describe("扩展初始化就绪边界", () => {
  it("ensureActive 在 session 初始化完成前等待而不是返回未就绪控制器", async () => {
    const handlers = handlersFor();
    const root = roots[0] ?? tmpdir();
    const entries: ProjectionEntry[] = [{
      type: "message",
      id: "a1",
      parentId: null,
      message: { role: "assistant", content: [{ type: "text", text: "hi" }] },
    }];
    const ctx = ctxFor(entries, root);
    const starting = handlers.get("session_start")?.(undefined, ctx);
    await hoisted.started;

    let compactSettled = false;
    const compactResult = handlers.get("session_compact")?.(undefined, ctx);
    const compact = Promise.resolve(compactResult).then(() => {
      compactSettled = true;
    });
    await Promise.resolve();
    expect(compactSettled).toBe(false);

    hoisted.release();
    await starting;
    await compact;
    expect(compactSettled).toBe(true);
  });
});
