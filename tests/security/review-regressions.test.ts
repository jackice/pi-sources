import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { normalizeHttpUri } from "../../src/core/normalize.js";
import { sortedRecords } from "../../src/core/registry.js";
import { applyObservation } from "../../src/core/registry.js";
import { buildEnvelope, emptySourcesState, validateEnvelope, type SourceObservationV1 } from "../../src/core/types.js";
import { loadConfig } from "../../src/pi/config.js";
import { DEFAULT_CONFIG, type SourcesConfig } from "../../src/pi/config.js";
import { SourcesController, type SessionContextLike } from "../../src/pi/controller.js";
import type { ProjectionEntry } from "../../src/core/projection.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  delete process.env.PI_SOURCES_CONFIG;
});

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-sources-review-"));
  roots.push(root);
  return root;
}

function context(entries: ProjectionEntry[] = []): SessionContextLike {
  return {
    cwd: workspace(),
    mode: "print",
    sessionManager: {
      getEntries: () => entries,
      getBranch: () => entries,
      getLeafId: () => entries.at(-1)?.id ?? null,
      getSessionId: () => "s",
    },
    ui: { setWidget: () => {}, notify: () => {} },
  };
}

function surfResult(url: string) {
  return {
    toolName: "bash",
    toolCallId: "b1",
    input: { command: "pi-sources-surf read https://example.com/page" },
    content: [
      {
        type: "text",
        text: JSON.stringify({
          piSourcesSurf: 1,
          ok: true,
          data: { url, title: "T", content: "body", contentStatus: "ready" },
        }),
      },
    ],
    details: undefined,
    isError: false,
  };
}

describe("评审回归", () => {
  it("Surf 结果持久化前重新归一化，并拒绝敏感 URL", async () => {
    const controller = new SourcesController({ ...DEFAULT_CONFIG, allowPrivateHosts: false });
    await controller.onSessionStart(context());
    expect(controller.onToolResult(surfResult("https://example.com/cb?access_token=SECRET"))).toBeUndefined();

    const ok = controller.onToolResult(surfResult("https://EXAMPLE.com:443/page?utm_source=x#section-1"));
    const envelope = validateEnvelope((ok?.details as Record<string, unknown>)["pi-sources"]);
    expect(envelope?.envelope.observations[0]).toMatchObject({
      uri: "https://example.com/page",
      kind: "web",
      locator: "section-1",
    });
  });

  it("denyHosts 同时作用于助手引用", async () => {
    const config: SourcesConfig = { ...DEFAULT_CONFIG, denyHosts: ["internal.example"] };
    const controller = new SourcesController(config);
    const ctx = context();
    await controller.onSessionStart(ctx);
    await controller.onTurnEnd(
      {
        outcome: "completed",
        messageEntryId: "a1",
        toolResultEntryIds: [],
        message: { role: "assistant", content: [{ type: "text", text: "[x](https://internal.example/secret)" }] },
        toolResults: [],
      },
      ctx,
    );
    expect(controller.getState().records.size).toBe(0);
  });

  it("toolResultEntryIds 与 toolResults 长度不一致时回退重建", async () => {
    const controller = new SourcesController(DEFAULT_CONFIG);
    const ctx = context();
    await controller.onSessionStart(ctx);
    controller.onToolResult(surfResult("https://example.com/a"));
    await controller.onTurnEnd(
      {
        outcome: "completed",
        messageEntryId: "a1",
        toolResultEntryIds: ["one"],
        message: { role: "assistant", content: [] },
        toolResults: [{ toolCallId: "b1" }, { toolCallId: "b2" }],
      },
      ctx,
    );
    expect(controller.getState().records.size).toBe(0);
  });

  it("details 合并失败不产生幽灵 observation", async () => {
    const controller = new SourcesController(DEFAULT_CONFIG);
    const ctx = context();
    await controller.onSessionStart(ctx);
    const event = surfResult("https://example.com/a");
    const result = controller.onToolResult({ ...event, details: { "pi-sources": { version: 1, observations: [] } } });
    expect(result).toBeUndefined();
    await controller.onTurnEnd(
      {
        outcome: "completed",
        messageEntryId: "a1",
        toolResultEntryIds: ["tool-1"],
        message: { role: "assistant", content: [] },
        toolResults: [{ toolCallId: "b1" }],
      },
      ctx,
    );
    expect(controller.getState().records.size).toBe(0);
  });

  it("denyHosts 对尾部点 FQDN 同样生效", async () => {
    const controller = new SourcesController({ ...DEFAULT_CONFIG, denyHosts: ["internal.example"] });
    const ctx = context();
    await controller.onSessionStart(ctx);
    await controller.onTurnEnd(
      {
        outcome: "completed",
        messageEntryId: "a1",
        toolResultEntryIds: [],
        message: { role: "assistant", content: [{ type: "text", text: "[x](https://internal.example./secret)" }] },
        toolResults: [],
      },
      ctx,
    );
    expect(controller.getState().records.size).toBe(0);
  });

  it("存在未覆盖的 pending observation 时不重复计数", async () => {
    const controller = new SourcesController(DEFAULT_CONFIG);
    const ctx = context();
    await controller.onSessionStart(ctx);
    controller.onToolResult(surfResult("https://example.com/a"));
    const nested = surfResult("https://example.com/b");
    controller.onToolResult({ ...nested, toolCallId: "nested" });
    await controller.onTurnEnd(
      {
        outcome: "completed",
        messageEntryId: "a1",
        toolResultEntryIds: ["tool-1"],
        message: { role: "assistant", content: [] },
        toolResults: [{ toolCallId: "b1" }],
      },
      ctx,
    );
    const record = [...controller.getState().records.values()].find((item) => item.uri === "https://example.com/a");
    expect(record?.observationCount ?? 0).toBeLessThanOrEqual(1);
  });

  it("适配器异常被隔离并计数", async () => {
    const controller = new SourcesController(DEFAULT_CONFIG);
    const ctx = context();
    await controller.onSessionStart(ctx);
    const hostile = {
      get type(): string {
        throw new Error("boom");
      },
    };
    const result = controller.onToolResult({
      toolName: "bash",
      toolCallId: "b1",
      input: { command: "pi-sources-surf read https://example.com" },
      content: [hostile],
      details: undefined,
      isError: false,
    });
    expect(result).toBeUndefined();
    expect(controller.diagnostics.adapterErrors).toBe(1);
  });

  it("fragment 内的查询参数与 localhost./IPv6 映射同样拒绝", () => {
    expect(normalizeHttpUri("https://app.example.com/#/callback?access_token=SECRET").ok).toBe(false);
    expect(normalizeHttpUri("https://example.com/page#foo?token=SECRET").ok).toBe(false);
    expect(normalizeHttpUri("http://localhost./x").ok).toBe(false);
    expect(normalizeHttpUri("http://[::]/x").ok).toBe(false);
    expect(normalizeHttpUri("http://[::ffff:127.0.0.1]/x").ok).toBe(false);
  });

  it("持久化字段的换行被清洗或拒绝", () => {
    const good = validateEnvelope({
      version: 1,
      observations: [
        { kind: "web", uri: "https://example.com/a", evidence: "accessed", adapter: "x", title: "ok\nURL: https://evil" },
      ],
    });
    expect(good?.envelope.observations[0]?.title).toBe("ok URL: https://evil");
    const bad = validateEnvelope({
      version: 1,
      observations: [{ kind: "web", uri: "https://example.com/\n", evidence: "accessed", adapter: "x" }],
    });
    expect(bad?.rejected).toBe(1);
  });

  it("recent-first 由单调序号决定，与随机 entry id 无关", () => {
    let state = emptySourcesState();
    const obs = (uri: string): SourceObservationV1 => ({ kind: "web", uri, evidence: "accessed", adapter: "x" });
    state = applyObservation(state, obs("https://example.com/a"), { entryId: "zz" });
    state = applyObservation(state, obs("https://example.com/b"), { entryId: "ab" });
    state = applyObservation(state, obs("https://example.com/a"), { entryId: "a0" });
    expect(sortedRecords(state).map((record) => record.uri)).toEqual([
      "https://example.com/a",
      "https://example.com/b",
    ]);
  });

  it("超长 URI 在写入 envelope 前被丢弃", () => {
    const { envelope } = buildEnvelope([
      { kind: "web", uri: `https://example.com/${"a".repeat(3000)}`, evidence: "accessed", adapter: "x" },
      { kind: "web", uri: "https://example.com/ok", evidence: "accessed", adapter: "x" },
    ]);
    expect(envelope.observations.map((observation) => observation.uri)).toEqual(["https://example.com/ok"]);
    expect(envelope.omitted).toBe(1);
  });

  it("非法配置值返回警告", () => {
    const path = join(workspace(), "pi-sources.json");
    writeFileSync(path, JSON.stringify({ enabled: "yes", maxSources: -1 }));
    process.env.PI_SOURCES_CONFIG = path;
    const loaded = loadConfig();
    expect(loaded.error).toBeDefined();
    expect(loaded.config.enabled).toBe(true);
    expect(loaded.config.maxSources).toBe(2000);
  });
});
