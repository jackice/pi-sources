import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { DEFAULT_CONFIG, type SourcesConfig } from "../../src/pi/config.js";
import { formatHud, SourcesController, type HudPort, type SessionContextLike } from "../../src/pi/controller.js";
import type { HudRenderModel } from "../../src/ui/hud-layout.js";
import { SOURCE_NAMESPACE, validateEnvelope } from "../../src/core/types.js";
import type { ProjectionEntry } from "../../src/core/projection.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-sources-controller-"));
  roots.push(root);
  return root;
}

function fakeContext(cwd: string, entries: ProjectionEntry[] = []): SessionContextLike & {
  notices: string[];
} {
  const notices: string[] = [];
  return {
    cwd,
    mode: "tui",
    sessionManager: {
      getEntries: () => entries,
      getBranch: () => entries,
      getLeafId: () => entries.at(-1)?.id ?? null,
      getSessionId: () => "session-1",
    },
    ui: {
      notify: (message) => notices.push(message),
    },
    notices,
  };
}

interface HudSpy extends HudPort {
  models: HudRenderModel[];
  clears: number;
}

function hudSpy(): HudSpy {
  return {
    models: [],
    clears: 0,
    update(model) {
      this.models.push(model);
    },
    clear() {
      this.clears += 1;
    },
  };
}

function branchWithAssistant(uri: string): ProjectionEntry[] {
  return [
    envelopeEntry("e1", null, uri),
    {
      type: "message",
      id: "e2",
      parentId: "e1",
      message: { role: "assistant", content: [{ type: "text", text: "no links" }] },
    },
  ];
}

function envelopeEntry(id: string, parentId: string | null, uri: string): ProjectionEntry {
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

describe("控制器", () => {
  it("tool_result 合并 details，保留未知字段", async () => {
    const cwd = workspace();
    mkdirSync(join(cwd, "docs"));
    writeFileSync(join(cwd, "docs", "a.md"), "# a\n");
    const controller = new SourcesController({ ...DEFAULT_CONFIG, allowPrivateHosts: true });
    const ctx = fakeContext(cwd);
    await controller.onSessionStart(ctx);
    controller.onToolCall({ toolName: "read", toolCallId: "t1", input: { path: "docs/a.md" } }, ctx);
    const result = controller.onToolResult({
      toolName: "read",
      toolCallId: "t1",
      input: { path: "docs/a.md" },
      content: [{ type: "text", text: "# a" }],
      details: { native: true },
      isError: false,
    });
    expect(result?.details).toMatchObject({ native: true });
    const merged = result?.details as Record<string, unknown>;
    const validated = validateEnvelope(merged[SOURCE_NAMESPACE]);
    expect(validated?.envelope.observations[0]?.evidence).toBe("accessed");
  });

  it("非对象 details、重复 namespace 与失败结果不写入", async () => {
    const cwd = workspace();
    mkdirSync(join(cwd, "docs"));
    writeFileSync(join(cwd, "docs", "a.md"), "# a\n");
    const controller = new SourcesController(DEFAULT_CONFIG);
    const ctx = fakeContext(cwd);
    await controller.onSessionStart(ctx);

    controller.onToolCall({ toolName: "read", toolCallId: "t1", input: { path: "docs/a.md" } }, ctx);
    expect(
      controller.onToolResult({
        toolName: "read",
        toolCallId: "t1",
        input: { path: "docs/a.md" },
        content: [{ type: "text", text: "" }],
        details: "not-an-object",
        isError: false,
      }),
    ).toBeUndefined();
    expect(controller.diagnostics.invalidDetails).toBe(1);

    controller.onToolCall({ toolName: "read", toolCallId: "t2", input: { path: "docs/a.md" } }, ctx);
    expect(
      controller.onToolResult({
        toolName: "read",
        toolCallId: "t2",
        input: { path: "docs/a.md" },
        content: [{ type: "text", text: "" }],
        details: { [SOURCE_NAMESPACE]: { version: 1, observations: [] } },
        isError: false,
      }),
    ).toBeUndefined();
    expect(controller.diagnostics.duplicateNamespace).toBe(1);

    controller.onToolCall({ toolName: "read", toolCallId: "t3", input: { path: "docs/a.md" } }, ctx);
    expect(
      controller.onToolResult({
        toolName: "read",
        toolCallId: "t3",
        input: { path: "docs/a.md" },
        content: [{ type: "text", text: "" }],
        details: undefined,
        isError: true,
      }),
    ).toBeUndefined();
  });

  it("turn_end 将工具访问与助手引用合并到同一来源", async () => {
    const controller = new SourcesController(DEFAULT_CONFIG);
    let leaf = "";
    const ctx = fakeContext(workspace());
    ctx.sessionManager.getLeafId = () => leaf;
    await controller.onSessionStart(ctx);
    const payload = {
      piSourcesSurf: 1,
      ok: true,
      data: { url: "https://example.com/a", title: "A", content: "body", contentStatus: "ready" },
    };
    controller.onToolResult({
      toolName: "bash",
      toolCallId: "t1",
      input: { command: "pi-sources-surf read https://example.com/a" },
      content: [{ type: "text", text: JSON.stringify(payload) }],
      details: undefined,
      isError: false,
    });
    leaf = "assistant-1";
    await controller.onTurnEnd(
      {
        outcome: "completed",
        messageEntryId: "assistant-1",
        toolResultEntryIds: ["tool-1"],
        message: { role: "assistant", content: [{ type: "text", text: "[a](https://example.com/a)" }] },
        toolResults: [{ toolCallId: "t1" }],
      },
      ctx,
    );
    const record = [...controller.getState().records.values()][0];
    expect(record?.evidence.has("accessed")).toBe(true);
    expect(record?.evidence.has("cited")).toBe(true);
  });

  it("A28: aborted turn 与中止消息不产生 cited", async () => {
    const controller = new SourcesController(DEFAULT_CONFIG);
    const ctx = fakeContext(workspace());
    await controller.onSessionStart(ctx);
    await controller.onTurnEnd(
      {
        outcome: "aborted",
        messageEntryId: "a1",
        toolResultEntryIds: [],
        message: { role: "assistant", content: [{ type: "text", text: "[x](https://example.com/x)" }] },
        toolResults: [],
      },
      ctx,
    );
    expect(controller.getState().records.size).toBe(0);
  });

  it("Surf 成功产生 accessed，重复加载顺序下仍保留原有 details", async () => {
    const controller = new SourcesController(DEFAULT_CONFIG);
    const ctx = fakeContext(workspace());
    await controller.onSessionStart(ctx);
    const payload = {
      piSourcesSurf: 1,
      ok: true,
      data: { url: "https://example.com/page", title: "Example", content: "hello", contentStatus: "ready" },
    };
    controller.onToolCall(
      { toolName: "bash", toolCallId: "b1", input: { command: "pi-sources-surf read https://example.com" } },
      ctx,
    );
    const result = controller.onToolResult({
      toolName: "bash",
      toolCallId: "b1",
      input: { command: "pi-sources-surf read https://example.com" },
      content: [{ type: "text", text: JSON.stringify(payload) }],
      details: { compressed: { lines: 2 } },
      isError: false,
    });
    expect(result?.details).toMatchObject({ compressed: { lines: 2 } });
  });

  it("HUD 默认隐藏仅 discovered，显示 accessed/linked 计数", async () => {
    const cwd = workspace();
    const entries = [envelopeEntry("e1", null, "file:///tmp/a.md")];
    const controller = new SourcesController(DEFAULT_CONFIG);
    const ctx = fakeContext(cwd, entries);
    const hud = hudSpy();
    controller.attachHud(hud);
    await controller.onSessionStart(ctx);
    expect(hud.models).toEqual([{ total: 1, accessed: 1, cited: 0, icons: true }]);
    expect(formatHud({ total: 8, attached: 0, accessed: 5, cited: 3, discovered: 0 })).toBe("Sources (8) · 5 accessed · 3 linked");
    expect(formatHud({ total: 2, attached: 0, accessed: 2, cited: 0, discovered: 0 })).toBe("Sources (2) · 2 accessed · 0 linked");
  });

  it("A33: 仅有 discovered 时 HUD 隐藏，面板仍可查看", async () => {
    const entries: ProjectionEntry[] = [
      {
        type: "message",
        id: "d1",
        parentId: null,
        message: {
          role: "toolResult",
          toolName: "bash",
          isError: false,
          details: {
            [SOURCE_NAMESPACE]: {
              version: 1,
              observations: [
                { kind: "web", uri: "https://example.com/d", evidence: "discovered", adapter: "surf" },
              ],
            },
          },
        },
      },
    ];
    const controller = new SourcesController(DEFAULT_CONFIG);
    const ctx = fakeContext(workspace(), entries);
    const hud = hudSpy();
    controller.attachHud(hud);
    await controller.onSessionStart(ctx);
    expect(controller.getCounts()).toEqual({ total: 1, attached: 0, accessed: 0, cited: 0, discovered: 1 });
    expect(controller.getHudModel().text).toBeUndefined();
    expect(hud.models).toEqual([]);
    expect(hud.clears).toBe(0);
  });

  it("enabled=false 停止新采集但保留历史投影", async () => {
    const cwd = workspace();
    mkdirSync(join(cwd, "docs"));
    writeFileSync(join(cwd, "docs", "a.md"), "# a\n");
    const config: SourcesConfig = { ...DEFAULT_CONFIG, enabled: false };
    const entries = [envelopeEntry("e1", null, "file:///tmp/a.md")];
    const controller = new SourcesController(config);
    const ctx = fakeContext(cwd, entries);
    await controller.onSessionStart(ctx);
    expect(controller.getCounts().total).toBe(1);
    controller.onToolCall({ toolName: "read", toolCallId: "t1", input: { path: "docs/a.md" } }, ctx);
    expect(
      controller.onToolResult({
        toolName: "read",
        toolCallId: "t1",
        input: { path: "docs/a.md" },
        content: [{ type: "text", text: "" }],
        details: undefined,
        isError: false,
      }),
    ).toBeUndefined();
  });

  it("会话切换后重新投影且不累积旧分支", async () => {
    const cwd = workspace();
    const controller = new SourcesController(DEFAULT_CONFIG);
    const hud = hudSpy();
    controller.attachHud(hud);
    const first = fakeContext(cwd, [envelopeEntry("a1", null, "file:///tmp/a.md")]);
    await controller.onSessionStart(first);
    expect(controller.getCounts().total).toBe(1);

    controller.onSessionShutdown();
    expect(hud.clears).toBe(1);

    const second = fakeContext(cwd, [envelopeEntry("b1", null, "file:///tmp/b.md")]);
    await controller.onSessionStart(second);
    expect([...controller.getState().records.values()].map((record) => record.uri)).toEqual(["file:///tmp/b.md"]);
  });

  it("V07: hud=false 或仅 discovered 且关闭显示时清除不出 HUD", async () => {
    const hidden = new SourcesController({ ...DEFAULT_CONFIG, hud: false });
    const hiddenHud = hudSpy();
    hidden.attachHud(hiddenHud);
    await hidden.onSessionStart(fakeContext(workspace(), [envelopeEntry("e1", null, "file:///tmp/a.md")]));
    expect(hiddenHud.models).toEqual([]);
    expect(hiddenHud.clears).toBe(0);

    const discovered = new SourcesController({ ...DEFAULT_CONFIG, includeDiscovered: true });
    const discoveredHud = hudSpy();
    discovered.attachHud(discoveredHud);
    const entries: ProjectionEntry[] = [
      {
        type: "message",
        id: "d1",
        parentId: null,
        message: {
          role: "toolResult",
          toolName: "bash",
          isError: false,
          details: {
            [SOURCE_NAMESPACE]: {
              version: 1,
              observations: [
                { kind: "web", uri: "https://example.com/d", evidence: "discovered", adapter: "surf" },
              ],
            },
          },
        },
      },
    ];
    await discovered.onSessionStart(fakeContext(workspace(), entries));
    expect(discoveredHud.models).toEqual([{ total: 1, accessed: 0, cited: 0, icons: true }]);
  });

  it("V08: 相同 model 不重复刷新，变化只更新模型", async () => {
    const controller = new SourcesController(DEFAULT_CONFIG);
    const hud = hudSpy();
    controller.attachHud(hud);
    const ctx = fakeContext(workspace(), [envelopeEntry("a1", null, "file:///tmp/a.md")]);
    await controller.onSessionStart(ctx);
    expect(hud.models).toHaveLength(1);
    await controller.refresh(ctx);
    expect(hud.models).toHaveLength(1);
    controller.onSessionShutdown();
    expect(hud.clears).toBe(1);
    controller.onSessionShutdown();
    expect(hud.clears).toBe(1);
  });

  it("V09/4.3: 旧 refresh 在 await 后不污染新会话", async () => {
    const controller = new SourcesController({ ...DEFAULT_CONFIG, allowPrivateHosts: true });
    const hud = hudSpy();
    controller.attachHud(hud);
    await controller.onSessionStart(fakeContext(workspace()));

    const pending = controller.refresh(fakeContext(workspace(), branchWithAssistant("file:///tmp/a.md")));
    controller.onSessionShutdown();
    const bCtx = fakeContext(workspace(), [envelopeEntry("b1", null, "file:///tmp/b.md")]);
    await controller.onSessionStart(bCtx);
    const afterB = hud.models.length;
    await pending;

    expect([...controller.getState().records.values()].map((record) => record.uri)).toEqual(["file:///tmp/b.md"]);
    expect(hud.models).toHaveLength(afterB);
    expect(hud.models.at(-1)).toEqual({ total: 1, accessed: 1, cited: 0, icons: true });
  });

  it("V09/4.3: 旧 turn_end 失败不触发对新会话的 refresh", async () => {
    const controller = new SourcesController({ ...DEFAULT_CONFIG, allowPrivateHosts: true });
    const hud = hudSpy();
    controller.attachHud(hud);
    const aCtx = fakeContext(workspace());
    await controller.onSessionStart(aCtx);
    (controller as unknown as { loadAssistantLinks: () => Promise<never> }).loadAssistantLinks = () =>
      Promise.reject(new Error("boom"));

    const pending = controller.onTurnEnd(
      {
        outcome: "completed",
        messageEntryId: "a1",
        toolResultEntryIds: [],
        message: { role: "assistant", content: [] },
        toolResults: [],
      },
      aCtx,
    );
    controller.onSessionShutdown();
    const bCtx = fakeContext(workspace(), [envelopeEntry("b1", null, "file:///tmp/b.md")]);
    await controller.onSessionStart(bCtx);
    const afterB = hud.models.length;
    await pending;

    expect([...controller.getState().records.values()].map((record) => record.uri)).toEqual(["file:///tmp/b.md"]);
    expect(hud.models).toHaveLength(afterB);
  });
});
