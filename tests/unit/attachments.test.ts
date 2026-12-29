import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { displayWidth } from "@jackice/pi-ui";

import { extractAssistantLinks } from "../../src/adapters/assistant.js";
import {
  AttachmentMediaCache,
  attachmentUri,
  mediaSourceId,
  parseUserImages,
  validateAttachmentEntry,
} from "../../src/adapters/attachment.js";
import { countSources, projectBranch, type ProjectionEntry } from "../../src/core/projection.js";
import {
  SOURCE_NAMESPACE,
  emptySourcesState,
  validateEnvelope,
  type SourceRecord,
  type SourcesState,
} from "../../src/core/types.js";
import { DEFAULT_CONFIG } from "../../src/pi/config.js";
import { SourcesController, type HudPort, type SessionContextLike } from "../../src/pi/controller.js";
import { BOOK_GLYPH, layoutHud, type HudRenderModel } from "../../src/ui/hud-layout.js";
import { FILTERS, filterSources, renderPanel, SourcesPanel } from "../../src/ui/view.js";

const PNG_A = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR4nGP4z8DAAMIM////ZwAAHu8E/KPItPcAAAAASUVORK5CYII=";
const PNG_B = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGNgYPgPhCAEJAAa8wP9N/j2EgAAAABJRU5ErkJggg==";
const SHA_A = createHash("sha256").update(Buffer.from(PNG_A, "base64")).digest("hex");
const SHA_B = createHash("sha256").update(Buffer.from(PNG_B, "base64")).digest("hex");

function userEntry(id: string, parentId: string | null, images: Array<{ data: string; mimeType?: string }> = []): ProjectionEntry {
  return {
    type: "message",
    id,
    parentId,
    message: {
      role: "user",
      content: [
        { type: "text", text: "hello" },
        ...images.map((image) => ({ type: "image", mimeType: image.mimeType ?? "image/png", data: image.data })),
      ],
    },
  };
}

function metadataEntry(
  id: string,
  parentId: string | null,
  userEntryId: string,
  attachments: Array<Record<string, unknown>>,
): ProjectionEntry {
  return {
    type: "custom",
    id,
    parentId,
    customType: "pi-prompt.attachments",
    data: { version: 1, userEntryId, attachments },
  } as ProjectionEntry;
}

function imageAttachment(
  imageIndex: number,
  imageSha256: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    imageIndex,
    kind: "image",
    title: "clip.png",
    mimeType: "image/png",
    imageSha256,
    width: 2,
    height: 2,
    ...overrides,
  };
}

function toolEntry(id: string, parentId: string | null, uri = "https://example.com/a"): ProjectionEntry {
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
          observations: [{ kind: "web", uri, evidence: "accessed", adapter: "surf" }],
        },
      },
    },
  };
}

function assistantEntry(id: string, parentId: string | null, text: string): ProjectionEntry {
  return {
    type: "message",
    id,
    parentId,
    message: { role: "assistant", content: [{ type: "text", text }] },
  };
}

function normalized(state: SourcesState): unknown {
  return {
    records: [...state.records.values()].map((record) => ({
      id: record.id,
      kind: record.kind,
      uri: record.uri,
      title: record.title,
      revision: record.revision,
      evidence: [...record.evidence].sort(),
      firstEntryId: record.firstEntryId,
      lastEntryId: record.lastEntryId,
      locators: [...record.locators],
      observationCount: record.observationCount,
      lastSequence: record.lastSequence,
      mimeType: record.mimeType,
      width: record.width,
      height: record.height,
      durationSeconds: record.durationSeconds,
      frameCount: record.frameCount,
      anonymous: record.anonymous,
    })),
    counts: countSources(state),
    skippedObservations: state.skippedObservations,
    omittedObservations: state.omittedObservations,
    rejectedObservations: state.rejectedObservations,
    attachmentConflicts: state.attachmentConflicts,
    unknownEnvelopeVersions: state.unknownEnvelopeVersions,
    truncatedInputs: state.truncatedInputs,
    nextObservationSequence: state.nextObservationSequence,
  };
}

function record(overrides: Partial<SourceRecord> & { id: string }): SourceRecord {
  return {
    id: overrides.id,
    kind: overrides.kind ?? "image",
    uri: overrides.uri ?? "attachment://u1/0",
    title: overrides.title ?? "clip.png",
    evidence: overrides.evidence ?? new Set(["attached"]),
    firstEntryId: overrides.firstEntryId ?? "u1",
    lastEntryId: overrides.lastEntryId ?? "u1",
    locators: overrides.locators ?? [],
    observationCount: overrides.observationCount ?? 1,
    lastSequence: overrides.lastSequence ?? 0,
    ...(overrides.revision === undefined ? {} : { revision: overrides.revision }),
    ...(overrides.mimeType === undefined ? {} : { mimeType: overrides.mimeType }),
    ...(overrides.width === undefined ? {} : { width: overrides.width }),
    ...(overrides.height === undefined ? {} : { height: overrides.height }),
    ...(overrides.durationSeconds === undefined ? {} : { durationSeconds: overrides.durationSeconds }),
    ...(overrides.frameCount === undefined ? {} : { frameCount: overrides.frameCount }),
    ...(overrides.anonymous === undefined ? {} : { anonymous: overrides.anonymous }),
  };
}

function state(records: SourceRecord[]): SourcesState {
  return { ...emptySourcesState(), records: new Map(records.map((item) => [item.id, item])) };
}

function fakeContext(entries: ProjectionEntry[]): SessionContextLike & { notices: string[] } {
  const notices: string[] = [];
  let leaf = entries.at(-1)?.id ?? null;
  let branch = entries;
  return {
    cwd: "/tmp",
    mode: "tui",
    sessionManager: {
      getEntries: () => entries,
      getBranch: () => branch,
      getLeafId: () => leaf,
      getSessionId: () => "session-1",
    },
    ui: { notify: (message) => notices.push(message) },
    notices,
    __setBranch(next: ProjectionEntry[]) {
      branch = next;
      leaf = next.at(-1)?.id ?? null;
    },
  } as SessionContextLike & { notices: string[]; __setBranch(next: ProjectionEntry[]): void };
}

describe("H4 协议校验与匿名 fallback", () => {
  it("旧 V1 envelope 封闭集合拒绝媒体 kind/evidence", () => {
    const invalidKind = validateEnvelope({
      version: 1,
      observations: [{ kind: "image", uri: "attachment://u1/0", evidence: "attached", adapter: "attachment" }],
    });
    expect(invalidKind?.envelope.observations).toEqual([]);
    expect(invalidKind?.rejected).toBe(1);
    const invalidEvidence = validateEnvelope({
      version: 1,
      observations: [{ kind: "web", uri: "https://example.com", evidence: "attached", adapter: "surf" }],
    });
    expect(invalidEvidence?.envelope.observations).toEqual([]);
    expect(invalidEvidence?.rejected).toBe(1);
  });

  it("持久化用户图片建立匿名 fallback，不计 accessed/cited/discovered", () => {
    const entries = [userEntry("u1", null, [{ data: PNG_A }])];
    const result = projectBranch(entries, undefined, { leafId: "u1" });
    expect(result.state.records.size).toBe(1);
    const item = [...result.state.records.values()][0]!;
    expect(item.id).toBe(mediaSourceId(attachmentUri("u1", 0)));
    expect(item.kind).toBe("image");
    expect(item.uri).toBe("attachment://u1/0");
    expect(item.title).toBe("会话图片（匿名）");
    expect(item.revision).toBe(SHA_A);
    expect(item.anonymous).toBe(true);
    expect([...item.evidence]).toEqual(["attached"]);
    expect(countSources(result.state)).toEqual({ total: 1, accessed: 0, cited: 0, discovered: 0, attached: 1 });
  });

  it("GIF 用户图片建立匿名 fallback，不计 rejected", () => {
    const entries = [userEntry("u1", null, [{ data: PNG_A, mimeType: "image/gif" }])];
    const result = projectBranch(entries, undefined, { leafId: "u1" });
    expect(result.state.rejectedObservations).toBe(0);
    expect(result.state.records.size).toBe(1);
    expect([...result.state.records.values()][0]).toMatchObject({ mimeType: "image/gif", anonymous: true });
  });

  it("metadata 任一项非法时整条拒绝，不部分升级", () => {
    const entries = [
      userEntry("u1", null, [{ data: PNG_A }, { data: PNG_B }]),
      metadataEntry("m1", "u1", "u1", [
        imageAttachment(0, SHA_A),
        imageAttachment(1, SHA_A),
      ]),
    ];
    const result = projectBranch(entries, undefined, { leafId: "m1" });
    expect(result.state.records.size).toBe(2);
    expect([...result.state.records.values()].every((item) => item.anonymous === true)).toBe(true);
    expect(result.state.rejectedObservations).toBe(1);
  });

  it("assistant 链接与 toolResult 增量投影顺序与冷重建一致（maxSources=1）", async () => {
    const entries = [
      userEntry("u1", null, []),
      assistantEntry("a1", "u1", "See [doc](https://example.com/x)"),
      toolEntry("t1", "a1", "https://example.com/y"),
    ];
    const ctx = fakeContext(entries.slice(0, 2)) as ReturnType<typeof fakeContext> & {
      __setBranch(next: ProjectionEntry[]): void;
    };
    const controller = new SourcesController({ ...DEFAULT_CONFIG, maxSources: 1 });
    await controller.onSessionStart(ctx);
    ctx.__setBranch(entries);
    await controller.refresh(ctx);
    const incremental = normalized(controller.getState());
    const rebuildController = new SourcesController({ ...DEFAULT_CONFIG, maxSources: 1 });
    const finalCtx = fakeContext(entries);
    await rebuildController.onSessionStart(finalCtx);
    expect(incremental).toEqual(normalized(rebuildController.getState()));
    expect([...controller.getState().records.values()].map((item) => item.uri)).toEqual(["https://example.com/x"]);
    const withExtractor = projectBranch(entries, undefined, { leafId: "t1", maxSources: 1, assistantLinks: extractAssistantLinks });
    expect(normalized(withExtractor.state)).toEqual(normalized(rebuildController.getState()));
  });

  it("合法 metadata 原位升级同 ID，不重复计数且增量等于重建", () => {
    const entries = [
      userEntry("u1", null, [{ data: PNG_A }]),
      metadataEntry("m1", "u1", "u1", [imageAttachment(0, SHA_A)]),
    ];
    const incremental = projectBranch(
      entries,
      projectBranch(entries.slice(0, 1), undefined, { leafId: "u1" }).state,
      { leafId: "m1", lastProjectedEntryId: "u1" },
    );
    const rebuild = projectBranch(entries, undefined, { leafId: "m1" });
    expect(incremental.mode).toBe("incremental");
    expect(incremental.state.records.size).toBe(1);
    const item = [...incremental.state.records.values()][0]!;
    expect(item.id).toBe(mediaSourceId(attachmentUri("u1", 0)));
    expect(item.title).toBe("clip.png");
    expect(item.anonymous).toBe(false);
    expect(item.width).toBe(2);
    expect(item.height).toBe(2);
    expect(item.observationCount).toBe(1);
    expect(normalized(incremental.state)).toEqual(normalized(rebuild.state));
  });

  it("视频 metadata 升级为 video 并保留时长/帧数，仍为同一记录", () => {
    const entries = [
      userEntry("u1", null, [{ data: PNG_A }]),
      metadataEntry("m1", "u1", "u1", [
        imageAttachment(0, SHA_A, {
          kind: "video",
          title: "recording.mp4",
          video: { durationSeconds: 12.5, frameCount: 6 },
        }),
      ]),
    ];
    const result = projectBranch(entries, undefined, { leafId: "m1" });
    expect(result.state.records.size).toBe(1);
    const item = [...result.state.records.values()][0]!;
    expect(item.kind).toBe("video");
    expect(item.title).toBe("recording.mp4");
    expect(item.durationSeconds).toBe(12.5);
    expect(item.frameCount).toBe(6);
    expect(item.anonymous).toBe(false);
    expect(countSources(result.state)).toEqual({ total: 1, accessed: 0, cited: 0, discovered: 0, attached: 1 });
  });
});

describe("H4 严格拒绝、冲突与配额", () => {
  it("未知版本、非法字段、错误 hash/mime、未来/缺失 user、重复索引均拒绝且保留匿名", () => {
    const base = [userEntry("u1", null, [{ data: PNG_A }])];
    const cases: Array<{ name: string; entry: ProjectionEntry }> = [
      {
        name: "unknown version",
        entry: { type: "custom", id: "m", parentId: "u1", customType: "pi-prompt.attachments", data: { version: 2 } } as ProjectionEntry,
      },
      { name: "missing user", entry: metadataEntry("m", "u1", "missing", [imageAttachment(0, SHA_A)]) },
      { name: "future user", entry: metadataEntry("m", null, "u2", [imageAttachment(0, SHA_A)]) },
      { name: "wrong hash", entry: metadataEntry("m", "u1", "u1", [imageAttachment(0, SHA_B)]) },
      { name: "wrong mime", entry: metadataEntry("m", "u1", "u1", [imageAttachment(0, SHA_A, { mimeType: "image/jpeg" })]) },
      { name: "duplicate index", entry: metadataEntry("m", "u1", "u1", [imageAttachment(0, SHA_A), imageAttachment(0, SHA_A)]) },
      { name: "control title", entry: metadataEntry("m", "u1", "u1", [imageAttachment(0, SHA_A, { title: "\u001b[31mclip" })]) },
      { name: "dimensions", entry: metadataEntry("m", "u1", "u1", [imageAttachment(0, SHA_A, { width: 9000 })]) },
      {
        name: "image with video",
        entry: metadataEntry("m", "u1", "u1", [imageAttachment(0, SHA_A, { video: { durationSeconds: 1, frameCount: 1 } })]),
      },
      {
        name: "video without video",
        entry: metadataEntry("m", "u1", "u1", [imageAttachment(0, SHA_A, { kind: "video" })]),
      },
    ];
    for (const item of cases) {
      const entries = item.name === "future user" ? [item.entry as ProjectionEntry, userEntry("u2", "m", [{ data: PNG_A }])] : [...base, item.entry];
      const result = projectBranch(entries, undefined, { leafId: entries.at(-1)!.id });
      expect(result.state.records.size, item.name).toBe(1);
      expect([...result.state.records.values()][0]?.anonymous, item.name).toBe(true);
      expect(result.state.rejectedObservations, item.name).toBe(1);
    }
  });

  it("同一合法 metadata 重复不累计 observationCount；冲突保留首个绑定并诊断", () => {
    const entries = [
      userEntry("u1", null, [{ data: PNG_A }]),
      metadataEntry("m1", "u1", "u1", [imageAttachment(0, SHA_A)]),
      metadataEntry("m2", "m1", "u1", [imageAttachment(0, SHA_A)]),
      metadataEntry("m3", "m2", "u1", [imageAttachment(0, SHA_A, { title: "second.png" })]),
    ];
    const result = projectBranch(entries, undefined, { leafId: "m3" });
    expect(result.state.records.size).toBe(1);
    const item = [...result.state.records.values()][0]!;
    expect(item.title).toBe("clip.png");
    expect(item.observationCount).toBe(1);
    expect(result.state.attachmentConflicts).toBe(1);
  });

  it("媒体占用 maxSources 配额，匿名 fallback 与 V1 来源共同计数", () => {
    const entries: ProjectionEntry[] = [
      toolEntry("t1", null),
      userEntry("u1", "t1", [{ data: PNG_A }]),
    ];
    const result = projectBranch(entries, undefined, { leafId: "u1", maxSources: 1 });
    expect(result.state.records.size).toBe(1);
    expect([...result.state.records.values()][0]?.kind).toBe("web");
    expect(result.state.skippedObservations).toBe(1);
  });

  it("只有当前祖先链上的真实用户图片与绑定进入投影", () => {
    const entries = [
      userEntry("root", null, [{ data: PNG_A }]),
      userEntry("a", "root", [{ data: PNG_B }]),
      metadataEntry("ma", "a", "a", [imageAttachment(0, SHA_B, { title: "a.png" })]),
      userEntry("b", "root", []),
      metadataEntry("mb", "b", "a", [imageAttachment(0, SHA_B, { title: "wrong-branch.png" })]),
    ];
    const branchA = projectBranch(entries, undefined, { leafId: "ma" });
    expect([...branchA.state.records.values()].map((item) => item.title).sort()).toEqual(["a.png", "会话图片（匿名）"]);
    const branchB = projectBranch(entries, undefined, { leafId: "mb" });
    expect([...branchB.state.records.values()].map((item) => item.uri)).toEqual(["attachment://root/0"]);
    expect(branchB.state.rejectedObservations).toBe(1);
  });

  it("图片摘要缓存命中时不再重新解析/散列同 entry", () => {
    const cache = new AttachmentMediaCache();
    const first = parseUserImages("u1", [{ type: "image", mimeType: "image/png", data: PNG_A }], cache);
    const second = parseUserImages("u1", [{ type: "image", mimeType: "image/png", data: "invalid" }], cache);
    expect(second).toEqual(first);
    expect(second.images[0]?.imageSha256).toBe(SHA_A);
  });

  it("validateAttachmentEntry 拒绝 bidi、超 tarball 预算与非法 SHA", () => {
    expect(
      validateAttachmentEntry({
        version: 1,
        userEntryId: "u1",
        attachments: [imageAttachment(0, SHA_A, { title: "a".repeat(300) })],
      }),
    ).toBeUndefined();
    expect(
      validateAttachmentEntry({
        version: 1,
        userEntryId: "u1",
        attachments: [imageAttachment(0, SHA_A, { title: "safe\u202etxt.exe" })],
      }),
    ).toBeUndefined();
    expect(
      validateAttachmentEntry({
        version: 1,
        userEntryId: "u1",
        attachments: [imageAttachment(0, "not-a-sha")],
      }),
    ).toBeUndefined();
    expect(
      validateAttachmentEntry({
        version: 1,
        userEntryId: "u1",
        attachments: Array.from({ length: 9 }, (_, index) => imageAttachment(index, SHA_A)),
      }),
    ).toBeUndefined();
  });
});

describe("H4 异步隔离与 UI/HUD", () => {
  it("同 session/generation 旧分支异步结果不污染 live Map/cursor/HUD", async () => {
    const base = [userEntry("u1", null, [{ data: PNG_A }])];
    const ctx = fakeContext(base) as ReturnType<typeof fakeContext> & {
      __setBranch(next: ProjectionEntry[]): void;
    };
    const controller = new SourcesController({ ...DEFAULT_CONFIG, allowPrivateHosts: true });
    const models: Array<HudRenderModel & { attached?: number }> = [];
    const hud: HudPort = {
      update: (model) => models.push(model as HudRenderModel & { attached?: number }),
      clear: () => {},
    };
    controller.attachHud(hud);
    await controller.onSessionStart(ctx);
    expect(controller.getCounts().attached).toBe(1);

    const branchA = [
      ...base,
      toolEntry("tA", "u1", "https://example.com/a"),
      assistantEntry("aA", "tA", "See [doc](https://example.com/b)"),
    ];
    const branchB = [
      ...base,
      userEntry("u2", "u1", [{ data: PNG_B }]),
    ];

    const { promise, resolve } = Promise.withResolvers<typeof import("../../src/adapters/assistant.js").extractAssistantLinks>();
    const original = (controller as unknown as {
      loadAssistantLinks: () => Promise<typeof import("../../src/adapters/assistant.js").extractAssistantLinks>;
    }).loadAssistantLinks.bind(controller);
    (controller as unknown as {
      loadAssistantLinks: () => Promise<typeof import("../../src/adapters/assistant.js").extractAssistantLinks>;
    }).loadAssistantLinks = () => promise;

    ctx.__setBranch(branchA);
    const pendingA = controller.refresh(ctx);
    await Promise.resolve();
    // live 状态在异步等待期间不能提前出现 A 分支来源
    expect(controller.getState().records.size).toBe(1);
    expect(controller.getState().records.size).toBe(1);

    ctx.__setBranch(branchB);
    await controller.refresh(ctx);
    expect(controller.getCounts().attached).toBe(2);
    expect((controller as unknown as { leafId: string | null }).leafId).toBe("u2");
    const afterB = [...controller.getState().records.values()].map((item) => item.uri).sort();
    expect(afterB).toEqual(["attachment://u1/0", "attachment://u2/0"].sort());
    const modelCountAfterB = models.length;

    const actual = await original();
    resolve(actual);
    await pendingA;
    await new Promise((resolveTick) => setTimeout(resolveTick, 0));

    const expectedB = projectBranch(branchB, undefined, { leafId: "u2" }).state;
    expect(normalized(controller.getState())).toEqual(normalized(expectedB));
    expect(models.length).toBe(modelCountAfterB);
    expect((controller as unknown as { leafId: string | null }).leafId).toBe("u2");
    expect(controller.getState().records.has(mediaSourceId(attachmentUri("u1", 0)))).toBe(true);
  });

  it("HUD attached-only 不因 includeDiscovered=false 隐藏，attached 计数在 full/compact 显示", async () => {
    const ctx = fakeContext([userEntry("u1", null, [{ data: PNG_A }])]);
    const controller = new SourcesController(DEFAULT_CONFIG);
    const seen: HudRenderModel[] = [];
    controller.attachHud({ update: (model) => seen.push(model), clear: () => {} });
    await controller.onSessionStart(ctx);
    expect(seen[0]).toMatchObject({ total: 1, attached: 1, accessed: 0, cited: 0, icons: true });
    expect(controller.getHudModel().text).toBeDefined();

    const model: HudRenderModel = { total: 8, attached: 2, accessed: 6, cited: 3, icons: true };
    const plain = (width: number) => layoutHud(model, width, displayWidth)?.map((segment) => segment.text).join("");
    expect(plain(80)).toBe(`${BOOK_GLYPH} Sources 8 │ 2 attached · 6 accessed · 3 linked`);
    const compact = `${BOOK_GLYPH} Sources 8 │ T:2 A:6 L:3`;
    expect(plain(displayWidth(compact))).toBe(compact);
    expect(plain(80)).not.toBe(
      layoutHud({ total: 8, accessed: 6, cited: 3, icons: true }, 80, displayWidth)?.map((segment) => segment.text).join(""),
    );
  });

  it("Attached 筛选、详情字段与媒体 Enter 不调用打开器", async () => {
    expect(FILTERS).toEqual(["all", "attached", "accessed", "cited", "discovered"]);
    const media = record({
      id: "m1",
      kind: "video",
      uri: "attachment://u1/0",
      title: "recording.mp4",
      revision: SHA_A,
      mimeType: "image/png",
      width: 960,
      height: 360,
      durationSeconds: 12.5,
      frameCount: 6,
      anonymous: false,
    });
    const web = record({ id: "w1", kind: "web", uri: "https://example.com/a", title: "Web", evidence: new Set(["accessed"]) });
    expect(filterSources([media, web], "attached", "").map((item) => item.id)).toEqual(["m1"]);
    const lines = renderPanel({
      records: [media],
      state: state([media]),
      width: 100,
      filter: "attached",
      query: "",
      selected: 0,
      page: 0,
    });
    const text = lines.join("\n");
    expect(text).toContain("recording.mp4");
    expect(text).toContain("960×360");
    expect(text).toContain("12.5s");
    expect(text).toContain("6");
    expect(text).toContain("Attached");

    let opened = 0;
    const panel = new SourcesPanel({
      state: state([media]),
      handlers: {
        onOpen: async () => {
          opened += 1;
          return { ok: true };
        },
        onCopy: async () => ({ ok: true }),
      },
      matchesKey: (data, action) => action === "tui.select.confirm" && data === "\r",
      done: () => {},
      requestRender: () => {},
    });
    panel.handleInput("\r");
    await Promise.resolve();
    expect(opened).toBe(0);
    expect(panel.render(100).join("\n")).toContain("details");
  });
});
