import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import piSourcesExtension from "../../src/index.js";
import type { HudComponent } from "../../src/pi/hud-binding.js";
import type { HudTheme } from "../../src/ui/hud-layout.js";
import type { ProjectionEntry } from "../../src/core/projection.js";
import { SOURCE_NAMESPACE } from "../../src/core/types.js";

const hoisted = vi.hoisted(() => {
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  return { gate: gate.promise, release: gate.resolve, started: started.promise, markStarted: started.resolve };
});

vi.mock("../../src/adapters/assistant.js", async () => {
  hoisted.markStarted();
  await hoisted.gate;
  return {
    extractAssistantLinks: (content: unknown) => {
      const text = JSON.stringify(content);
      const match = /\((https:\/\/[^)]+)\)/.exec(text);
      return match
        ? [{ kind: "web", uri: match[1], evidence: "cited", adapter: "assistant" }]
        : [];
    },
  };
});

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;

const theme: HudTheme = { fg: (_token, text) => text, bold: (text) => text };
const roots: string[] = [];
const previousConfig = process.env.PI_SOURCES_CONFIG;

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (previousConfig === undefined) delete process.env.PI_SOURCES_CONFIG;
  else process.env.PI_SOURCES_CONFIG = previousConfig;
});

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "pi-sources-index-"));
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

interface UiState {
  factoryCalls: number;
  clears: number;
  component: HudComponent | undefined;
}

function fakeUi(): { ui: ExtensionContext["ui"]; state: UiState } {
  const state: UiState = { factoryCalls: 0, clears: 0, component: undefined };
  const ui = {
    setWidget(_key: string, content: unknown) {
      if (content === undefined) {
        state.clears += 1;
        state.component?.dispose();
        state.component = undefined;
        return;
      }
      if (typeof content === "function") {
        state.factoryCalls += 1;
        state.component?.dispose();
        state.component = (content as (tui: unknown, hudTheme: HudTheme) => HudComponent)(
          { requestRender: () => {} },
          theme,
        );
      }
    },
    notify() {},
  } as unknown as ExtensionContext["ui"];
  return { ui, state };
}

function ctxFor(
  mode: "tui" | "print",
  entries: ProjectionEntry[],
  sessionId: string,
  ui: ExtensionContext["ui"],
  cwd: string,
): ExtensionContext {
  return {
    mode,
    cwd,
    ui,
    sessionManager: {
      getEntries: () => entries,
      getBranch: () => entries,
      getLeafId: () => entries.at(-1)?.id ?? null,
      getSessionId: () => sessionId,
      getEntry: (id: string) => entries.find((entry) => entry.id === id),
    },
  } as unknown as ExtensionContext;
}

function envelope(id: string, parentId: string | null, uri: string): ProjectionEntry {
  return {
    type: "message",
    id,
    parentId,
    message: {
      role: "toolResult",
      toolName: "read",
      isError: false,
      details: {
        [SOURCE_NAMESPACE]: {
          version: 1,
          observations: [{ kind: "document", uri, evidence: "accessed", adapter: "document" }],
        },
      },
    },
  };
}

function assistant(id: string, parentId: string | null, text: string): ProjectionEntry {
  return {
    type: "message",
    id,
    parentId,
    message: { role: "assistant", content: [{ type: "text", text }] },
  };
}

describe("扩展生命周期归属", () => {
  it("旧挂载收尾不解除新会话 HUD，迟到 turn_end 不污染新计数", async () => {
    const handlers = handlersFor();
    const { ui, state } = fakeUi();
    const root = roots[0] ?? tmpdir();
    const aEntries = [envelope("a1", null, "file:///tmp/a.md"), assistant("a2", "a1", "no links")];
    const aCtx = ctxFor("tui", aEntries, "session-a", ui, root);
    const startingA = handlers.get("session_start")?.(undefined, aCtx);
    await hoisted.started;

    handlers.get("session_shutdown")?.(undefined, aCtx);
    const bEntries = [envelope("b1", null, "file:///tmp/b.md")];
    const bCtx = ctxFor("tui", bEntries, "session-b", ui, root);
    await handlers.get("session_start")?.(undefined, bCtx);
    hoisted.release();
    await startingA;

    const afterB = state.component?.render(120)[0] ?? "";
    expect(afterB).toContain("Sources 1");
    expect(afterB).toContain("1 accessed · 0 linked");
    expect(state.factoryCalls).toBe(1);

    bEntries.push(assistant("b2", "b1", "[b](https://example.com/b)"));
    await handlers.get("turn_end")?.(
      {
        outcome: "completed",
        messageEntryId: "a2",
        toolResultEntryIds: [],
        message: { role: "assistant", content: [{ type: "text", text: "[a](https://example.com/a)" }] },
        toolResults: [],
      },
      aCtx,
    );
    expect(state.component?.render(120)[0]).toBe(afterB);

    await handlers.get("turn_end")?.(
      {
        outcome: "completed",
        messageEntryId: "b2",
        toolResultEntryIds: [],
        message: { role: "assistant", content: [{ type: "text", text: "[b](https://example.com/b)" }] },
        toolResults: [],
      },
      bCtx,
    );
    expect(state.component?.render(120)[0]).toContain("Sources 2");
    expect(state.component?.render(120)[0]).toContain("1 accessed · 1 linked");
  });

  it("同一 manager 的旧分支 turn_end 不写入当前分支", async () => {
    const handlers = handlersFor();
    const { ui, state } = fakeUi();
    const root = roots[0] ?? tmpdir();
    const aEntries = [envelope("a1", null, "file:///tmp/a.md"), assistant("a2", "a1", "no links")];
    const manager = {
      getEntries: () => [...aEntries, ...bEntries],
      getBranch: () => bEntries,
      getLeafId: () => "b1",
      getSessionId: () => "session-shared",
      getEntry: (id: string) => [...aEntries, ...bEntries].find((entry) => entry.id === id),
    };
    const bEntries = [envelope("b1", null, "file:///tmp/b.md")];
    const ctx = { mode: "tui", cwd: root, ui, sessionManager: manager } as unknown as ExtensionContext;
    await handlers.get("session_start")?.(undefined, ctx);
    handlers.get("session_shutdown")?.(undefined, ctx);
    await handlers.get("session_start")?.(undefined, ctx);
    const afterB = state.component?.render(120)[0] ?? "";
    expect(afterB).toContain("Sources 1");

    await handlers.get("turn_end")?.(
      {
        outcome: "completed",
        messageEntryId: "a2",
        toolResultEntryIds: [],
        message: { role: "assistant", content: [{ type: "text", text: "[a](https://example.com/a)" }] },
        toolResults: [],
      },
      ctx,
    );
    expect(state.component?.render(120)[0]).toBe(afterB);
  });

  it("迟到 session_tree 不把旧分支投影进新会话", async () => {
    const handlers = handlersFor();
    const { ui, state } = fakeUi();
    const root = roots[0] ?? tmpdir();
    const aCtx = ctxFor(
      "tui",
      [envelope("a1", null, "file:///tmp/a1.md"), envelope("a2", "a1", "file:///tmp/a2.md")],
      "session-a",
      ui,
      root,
    );
    await handlers.get("session_start")?.(undefined, aCtx);
    handlers.get("session_shutdown")?.(undefined, aCtx);
    const bCtx = ctxFor("tui", [envelope("b1", null, "file:///tmp/b.md")], "session-b", ui, root);
    await handlers.get("session_start")?.(undefined, bCtx);
    const afterB = state.component?.render(120)[0] ?? "";
    expect(afterB).toContain("Sources 1");

    await handlers.get("session_tree")?.(undefined, aCtx);
    expect(state.component?.render(120)[0]).toBe(afterB);
    await handlers.get("session_compact")?.(undefined, aCtx);
    expect(state.component?.render(120)[0]).toBe(afterB);
  });

  it("无 shutdown 的挂载替换会先清除旧 owner 的 key", async () => {
    const handlers = handlersFor();
    const { ui, state } = fakeUi();
    const root = roots[0] ?? tmpdir();
    const aCtx = ctxFor("tui", [envelope("a1", null, "file:///tmp/a.md")], "session-a", ui, root);
    await handlers.get("session_start")?.(undefined, aCtx);
    expect(state.component?.render(120)[0]).toContain("Sources 1");

    const bCtx = ctxFor("tui", [], "session-b", ui, root);
    await handlers.get("session_start")?.(undefined, bCtx);
    expect(state.clears).toBeGreaterThanOrEqual(1);
    expect(state.component).toBeUndefined();
  });

  it("非 TUI 并发首批事件复用同一次启动", async () => {
    const handlers = handlersFor();
    const { ui } = fakeUi();
    const root = roots[0] ?? tmpdir();
    writeFileSync(join(root, "doc.md"), "# doc\n");
    const ctx = ctxFor("print", [], "print-session", ui, root);
    const call = handlers.get("tool_call")?.(
      { toolName: "read", toolCallId: "t1", input: { path: "doc.md" } },
      ctx,
    );
    const result = handlers.get("tool_result")?.(
      {
        toolName: "read",
        toolCallId: "t1",
        input: { path: "doc.md" },
        content: [{ type: "text", text: "# doc" }],
        details: undefined,
        isError: false,
      },
      ctx,
    );
    const [, details] = await Promise.all([call, result]);
    const merged = (details as { details?: Record<string, unknown> } | undefined)?.details;
    expect(merged?.[SOURCE_NAMESPACE]).toBeDefined();
  });
});
