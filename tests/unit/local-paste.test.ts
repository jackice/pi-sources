import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import {
  PASTE_CUSTOM_TYPE,
  serializePasteReference,
  validatePasteAttachmentEntry,
} from "../../src/adapters/paste.js";
import { countSources, projectBranch, type ProjectionEntry } from "../../src/core/projection.js";
import { SOURCE_NAMESPACE, sourceId } from "../../src/core/types.js";
import {
  confirmPasteReadBinding,
  createPasteReadBinding,
} from "../../src/pi/read-binding.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn(); });
const UUID = "11111111-1111-4111-8111-111111111111";
const SESSION_HASH = "a".repeat(64);

function pasteRef(path: string): string {
  return serializePasteReference(UUID, path);
}

function userEntry(id: string, parentId: string | null, text: string): ProjectionEntry {
  return {
    type: "message", id, parentId,
    message: { role: "user", content: [{ type: "text", text }] },
  };
}

function pasteEntry(id: string, parentId: string | null, userEntryId: string, path: string, sha256: string, extra: Record<string, unknown> = {}): ProjectionEntry {
  return {
    type: "custom", id, parentId, customType: PASTE_CUSTOM_TYPE,
    data: {
      version: 1, userEntryId,
      files: [{
        id: UUID, path, title: "Pasted 153 lines", sha256, bytes: 3, lines: 153,
        reference: pasteRef(path), ...extra,
      }],
    },
  };
}

function readResultEntry(id: string, parentId: string | null, uri: string): ProjectionEntry {
  return {
    type: "message", id, parentId,
    message: {
      role: "toolResult", toolName: "read", isError: false,
      details: {
        [SOURCE_NAMESPACE]: {
          version: 1,
          observations: [{ kind: "document", uri, evidence: "accessed", adapter: "document" }],
        },
      },
    },
  };
}

describe("pi-prompt.pastes schema", () => {
  it("严格校验版本、路径、引用、sha256、大小与唯一性", () => {
    const path = `/tmp/agent/attachments/pastes/${SESSION_HASH}/${UUID}.md`;
    const valid = {
      version: 1, userEntryId: "u1",
      files: [{ id: UUID, path, title: "Pasted 153 lines", sha256: "a".repeat(64), bytes: 3, lines: 153, reference: pasteRef(path) }],
    };
    expect(validatePasteAttachmentEntry(valid)).toBeTruthy();
    expect(validatePasteAttachmentEntry({ ...valid, version: 2 })).toBeUndefined();
    expect(validatePasteAttachmentEntry({ ...valid, extra: true })).toBeUndefined();
    expect(validatePasteAttachmentEntry({ ...valid, files: [{ ...valid.files[0], path: "/etc/passwd", reference: pasteRef("/etc/passwd") }] })).toBeUndefined();
    expect(validatePasteAttachmentEntry({ ...valid, files: [{ ...valid.files[0], reference: valid.files[0]!.reference + "x" }] })).toBeUndefined();
    expect(validatePasteAttachmentEntry({ ...valid, files: [{ ...valid.files[0], sha256: "A".repeat(64) }] })).toBeUndefined();
  });
});

describe("local attachment projection", () => {
  const path = `/tmp/agent/attachments/pastes/${SESSION_HASH}/${UUID}.md`;
  const sha = createHash("sha256").update("abc").digest("hex");
  const uri = pathToFileURL(path).href;
  const pasteRoot = "/tmp/agent/attachments/pastes";

  it("仅在先于 custom entry 的持久化用户消息含完整引用时投影为 document attached，无 revision", () => {
    const entries = [
      userEntry("u1", null, `请看 ${pasteRef(path)}`),
      pasteEntry("p1", "u1", "u1", path, sha),
    ];
    const result = projectBranch(entries, undefined, { leafId: "p1", pasteRoot });
    expect(result.state.records.size).toBe(1);
    const record = [...result.state.records.values()][0]!;
    expect(record.id).toBe(sourceId("document", uri, undefined));
    expect(record.kind).toBe("document");
    expect(record.uri).toBe(uri);
    expect(record.title).toBe("Pasted 153 lines");
    expect(record.revision).toBeUndefined();
    expect(record.localAttachment).toEqual({ sha256: sha, bytes: 3, lines: 153 });
    expect([...record.evidence]).toEqual(["attached"]);
    expect(countSources(result.state)).toEqual({ total: 1, attached: 1, accessed: 0, cited: 0, discovered: 0 });
  });

  it("拒绝伪造引用、祖先缺失、路径逃逸与 root 外路径", () => {
    const missingRef = projectBranch([
      userEntry("u1", null, "no attachment reference"),
      pasteEntry("p1", "u1", "u1", path, sha),
    ], undefined, { leafId: "p1", pasteRoot });
    expect(missingRef.state.records.size).toBe(0);
    expect(missingRef.state.rejectedObservations).toBeGreaterThan(0);

    const wrongAncestor = projectBranch([
      userEntry("u1", null, pasteRef(path)),
      pasteEntry("p1", "u1", "other", path, sha),
    ], undefined, { leafId: "p1", pasteRoot });
    expect(wrongAncestor.state.records.size).toBe(0);

    const outside = "/tmp/other/attachments/pastes/" + SESSION_HASH + `/${UUID}.md`;
    const escaped = projectBranch([
      userEntry("u1", null, pasteRef(outside)),
      pasteEntry("p1", "u1", "u1", outside, sha),
    ], undefined, { leafId: "p1", pasteRoot });
    expect(escaped.state.records.size).toBe(0);

    const traversal = `/tmp/agent/attachments/pastes/${SESSION_HASH}/../../${UUID}.md`;
    const traversalRef = `[Local attachment: paste-${UUID}.md; read path: ${JSON.stringify(traversal)}]`;
    expect(validatePasteAttachmentEntry({ version: 1, userEntryId: "u1", files: [
      { id: UUID, path: traversal, title: "Pasted 153 lines", sha256: sha, bytes: 3, lines: 153, reference: traversalRef },
    ] })).toBeUndefined();
  });

  it("成功 read 在同一 URI 合并 accessed；重复 entry 幂等；哈希冲突拒绝且不误记 accessed", () => {
    const entries = [
      userEntry("u1", null, pasteRef(path)),
      pasteEntry("p1", "u1", "u1", path, sha),
      pasteEntry("p2", "p1", "u1", path, sha),
      readResultEntry("r1", "p2", uri),
    ];
    const result = projectBranch(entries, undefined, { leafId: "r1", pasteRoot });
    expect(result.state.records.size).toBe(1);
    const record = [...result.state.records.values()][0]!;
    expect([...record.evidence].sort()).toEqual(["accessed", "attached"]);
    expect(countSources(result.state)).toEqual({ total: 1, attached: 1, accessed: 1, cited: 0, discovered: 0 });

    const conflictSha = createHash("sha256").update("different").digest("hex");
    const conflict = projectBranch([
      userEntry("u1", null, `${pasteRef(path)}`),
      pasteEntry("p1", "u1", "u1", path, sha),
      pasteEntry("p2", "p1", "u1", path, conflictSha, { sha256: conflictSha }),
    ], undefined, { leafId: "p2", pasteRoot });
    expect(conflict.state.records.size).toBe(1);
    expect(conflict.state.attachmentConflicts).toBe(1);
    expect([...conflict.state.records.values()][0]!.evidence.has("accessed")).toBe(false);
  });

  it("完整重建与增量一致，fork 继承祖先来源", () => {
    const entries = [
      userEntry("u1", null, pasteRef(path)),
      pasteEntry("p1", "u1", "u1", path, sha),
      readResultEntry("r1", "p1", uri),
    ];
    const full = projectBranch(entries, undefined, { leafId: "r1", pasteRoot });
    const first = projectBranch(entries.slice(0, 2), undefined, { leafId: "p1", pasteRoot });
    const incremental = projectBranch(entries, first.state, { leafId: "r1", lastProjectedEntryId: "p1", pasteRoot });
    expect(incremental.state).toEqual(full.state);
    const fork = projectBranch(entries.slice(0, 2), undefined, { leafId: "p1", pasteRoot });
    expect(fork.state.records.size).toBe(1);
  });
});

describe("controlled paste read binding", () => {
  async function fixture() {
    const agentDir = await mkdtemp(join(tmpdir(), "pi-sources-paste-"));
    cleanups.push(() => rm(agentDir, { recursive: true, force: true }));
    const root = join(agentDir, "attachments", "pastes");
    const session = join(root, SESSION_HASH);
    await mkdir(session, { recursive: true });
    const path = join(session, `${UUID}.md`);
    const text = "abc";
    await writeFile(path, text);
    const sha = createHash("sha256").update(text).digest("hex");
    const state = projectBranch([
      userEntry("u1", null, pasteRef(path)),
      pasteEntry("p1", "u1", "u1", path, sha),
    ], undefined, { leafId: "p1", pasteRoot: root }).state;
    return { agentDir, root, path, sha, state };
  }

  it("只对当前分支已验证记录的确切路径建立绑定，读取前后哈希一致才返回成功", async () => {
    const f = await fixture();
    const ok = await createPasteReadBinding(f.path, { pasteRoot: f.root, state: f.state });
    expect(ok.ok).toBe(true);
    if (!ok.ok) throw new Error("expected binding");
    expect(ok.binding.sha256).toBe(f.sha);
    expect(await confirmPasteReadBinding(ok.binding)).toBe(true);
    await writeFile(f.path, "changed");
    expect(await confirmPasteReadBinding(ok.binding)).toBe(false);
    const changed = await createPasteReadBinding(f.path, { pasteRoot: f.root, state: f.state });
    expect(changed).toMatchObject({ ok: false, reason: "changed" });
  });

  it("拒绝 root 外路径、symlink、未附着路径和缺失文件", async () => {
    const f = await fixture();
    const outside = join(f.agentDir, "outside.md");
    await writeFile(outside, "abc");
    expect(await createPasteReadBinding(outside, { pasteRoot: f.root, state: f.state })).toMatchObject({ ok: false });
    const linkDir = join(f.root, "b".repeat(64));
    await mkdir(linkDir, { recursive: true });
    const link = join(linkDir, `${UUID}.md`);
    await symlink(f.path, link);
    expect(await createPasteReadBinding(link, { pasteRoot: f.root, state: f.state })).toMatchObject({ ok: false });
    const other = join(join(f.root, SESSION_HASH), "22222222-2222-4222-8222-222222222222.md");
    await writeFile(other, "abc");
    expect(await createPasteReadBinding(other, { pasteRoot: f.root, state: f.state })).toMatchObject({ ok: false, reason: "not_attached" });
    await rm(f.path);
    expect(await createPasteReadBinding(f.path, { pasteRoot: f.root, state: f.state })).toMatchObject({ ok: false, reason: "missing" });
  });
});

describe("controller read channel and Sources UI", () => {
  it("read tool_call 前补投影、成功后合并 accessed，Open 重验缺失/变化并保留历史", async () => {
    const { SourcesController } = await import("../../src/pi/controller.js");
    const { renderPanel } = await import("../../src/ui/view.js");
    const agentDir = await mkdtemp(join(tmpdir(), "pi-sources-ctrl-"));
    cleanups.push(() => rm(agentDir, { recursive: true, force: true }));
    const cwd = join(agentDir, "workspace");
    await mkdir(cwd, { recursive: true });
    const root = join(agentDir, "attachments", "pastes");
    const session = join(root, SESSION_HASH);
    await mkdir(session, { recursive: true });
    const path = join(session, `${UUID}.md`);
    await writeFile(path, "abc");
    const sha = createHash("sha256").update("abc").digest("hex");
    const branch: ProjectionEntry[] = [
      userEntry("u1", null, `分析 ${pasteRef(path)}`),
      pasteEntry("p1", "u1", "u1", path, sha),
    ];
    let leaf = "p1";
    const notices: string[] = [];
    const ctx = {
      cwd, mode: "tui" as const,
      ui: { notify: (message: string) => notices.push(message) },
      sessionManager: {
        getEntries: () => branch,
        getBranch: () => branch,
        getLeafId: () => leaf,
        getSessionId: () => "session-1",
      },
    };
    const controller = new SourcesController({
      enabled: true, hud: true, hudIcons: true, includeDiscovered: false,
      adapters: { surf: true, document: true }, denyHosts: [], maxSources: 2000, allowPrivateHosts: false,
    }, { agentDir });
    await controller.onSessionStart(ctx);
    expect(controller.getCounts()).toEqual({ total: 1, attached: 1, accessed: 0, cited: 0, discovered: 0 });
    const uri = pathToFileURL(path).href;
    const beforePanel = renderPanel({
      records: [...controller.getState().records.values()], state: controller.getState(), width: 80,
      filter: "all", query: "", selected: 0, page: 0,
    }).join("\n");
    expect(beforePanel).toContain("Docs");
    expect(beforePanel).toContain("Pasted 153 lines");
    expect(beforePanel).toContain("Type: Local attachment · 3 B · 153 lines");
    expect(beforePanel).toContain("Evidence: attached");
    expect(beforePanel).not.toContain("Evidence: attached+accessed");

    await controller.onToolCallAsync({ toolName: "read", toolCallId: "t1", input: { path } }, ctx);
    const result = await controller.onToolResultAsync({
      toolName: "read", toolCallId: "t1", input: { path },
      content: [{ type: "text", text: "abc" }], details: undefined, isError: false,
    }, ctx);
    expect(result?.details).toMatchObject({
      "pi-sources": { version: 1, observations: [{ kind: "document", uri, evidence: "accessed", adapter: "document" }] },
    });
    branch.push({
      type: "message", id: "r1", parentId: "p1",
      message: { role: "toolResult", toolName: "read", isError: false, content: [{ type: "text", text: "abc" }], details: result?.details },
    });
    leaf = "r1";
    await controller.onTurnEnd({
      messageEntryId: "r1", toolResultEntryIds: ["r1"], toolResults: [{ toolCallId: "t1" }], outcome: "completed",
      message: { role: "assistant", content: [{ type: "text", text: "done" }] },
    } as never, ctx);
    expect(controller.getCounts()).toEqual({ total: 1, attached: 1, accessed: 1, cited: 0, discovered: 0 });
    const record = [...controller.getState().records.values()][0]!;
    const afterPanel = renderPanel({
      records: [record], state: controller.getState(), width: 80,
      filter: "all", query: "", selected: 0, page: 0,
    }).join("\n");
    expect(afterPanel).toContain("Accessed");
    expect(afterPanel).toContain("Evidence: attached+accessed");

    expect(await controller.localAttachmentOpenTarget(record)).toEqual({ ok: true, uri });
    await writeFile(path, "changed");
    expect(await controller.localAttachmentOpenTarget(record)).toEqual({ ok: false, reason: "File changed" });
    await rm(path);
    expect(await controller.localAttachmentOpenTarget(record)).toEqual({ ok: false, reason: "File missing" });
    expect(controller.getState().records.size).toBe(1);
    expect(notices).toEqual([]);
  });

  it("读取后文件变化不产生 accessed；read 失败也不产生 accessed", async () => {
    const { SourcesController } = await import("../../src/pi/controller.js");
    const agentDir = await mkdtemp(join(tmpdir(), "pi-sources-ctrl2-"));
    cleanups.push(() => rm(agentDir, { recursive: true, force: true }));
    const cwd = join(agentDir, "workspace");
    await mkdir(cwd, { recursive: true });
    const root = join(agentDir, "attachments", "pastes");
    const session = join(root, SESSION_HASH);
    await mkdir(session, { recursive: true });
    const path = join(session, `${UUID}.md`);
    await writeFile(path, "abc");
    const sha = createHash("sha256").update("abc").digest("hex");
    const branch: ProjectionEntry[] = [
      userEntry("u1", null, pasteRef(path)),
      pasteEntry("p1", "u1", "u1", path, sha),
    ];
    const ctx = {
      cwd, mode: "tui" as const, ui: { notify: () => {} },
      sessionManager: { getEntries: () => branch, getBranch: () => branch, getLeafId: () => "p1", getSessionId: () => "session-1" },
    };
    const controller = new SourcesController({
      enabled: true, hud: true, hudIcons: true, includeDiscovered: false,
      adapters: { surf: true, document: true }, denyHosts: [], maxSources: 2000, allowPrivateHosts: false,
    }, { agentDir });
    await controller.onSessionStart(ctx);
    const call = { toolName: "read", toolCallId: "t1", input: { path } };
    await controller.onToolCallAsync(call, ctx);
    await writeFile(path, "changed");
    const result = await controller.onToolResultAsync({
      ...call, content: [{ type: "text", text: "changed" }], details: undefined, isError: false,
    }, ctx);
    expect(result).toBeUndefined();

    await writeFile(path, "abc");
    await controller.onToolCallAsync({ ...call, toolCallId: "t2" }, ctx);
    const failed = await controller.onToolResultAsync({
      ...call, toolCallId: "t2", content: [{ type: "text", text: "error" }], details: undefined, isError: true,
    }, ctx);
    expect(failed).toBeUndefined();
  });

  it("cwd 包含 pasteRoot 时变化后的附件仍必须走 SHA256 通道，不得误记 accessed", async () => {
    const { SourcesController } = await import("../../src/pi/controller.js");
    const agentDir = await mkdtemp(join(tmpdir(), "pi-sources-ctrl4-"));
    cleanups.push(() => rm(agentDir, { recursive: true, force: true }));
    const root = join(agentDir, "attachments", "pastes");
    const session = join(root, SESSION_HASH);
    await mkdir(session, { recursive: true });
    const path = join(session, `${UUID}.md`);
    await writeFile(path, "abc");
    const sha = createHash("sha256").update("abc").digest("hex");
    const branch: ProjectionEntry[] = [
      userEntry("u1", null, pasteRef(path)),
      pasteEntry("p1", "u1", "u1", path, sha),
    ];
    const ctx = {
      cwd: agentDir, mode: "tui" as const, ui: { notify: () => {} },
      sessionManager: { getEntries: () => branch, getBranch: () => branch, getLeafId: () => "p1", getSessionId: () => "session-1" },
    };
    const controller = new SourcesController({
      enabled: true, hud: true, hudIcons: true, includeDiscovered: false,
      adapters: { surf: true, document: true }, denyHosts: [], maxSources: 2000, allowPrivateHosts: false,
    }, { agentDir });
    await controller.onSessionStart(ctx);
    await writeFile(path, "changed");
    await controller.onToolCallAsync({ toolName: "read", toolCallId: "t1", input: { path } }, ctx);
    const result = await controller.onToolResultAsync({
      toolName: "read", toolCallId: "t1", input: { path },
      content: [{ type: "text", text: "changed" }], details: undefined, isError: false,
    }, ctx);
    expect(result).toBeUndefined();
    expect(controller.getCounts()).toEqual({ total: 1, attached: 1, accessed: 0, cited: 0, discovered: 0 });
    await writeFile(path, "abc");
    await controller.onToolCallAsync({ toolName: "read", toolCallId: "t2", input: { path } }, ctx);
    const restored = await controller.onToolResultAsync({
      toolName: "read", toolCallId: "t2", input: { path },
      content: [{ type: "text", text: "abc" }], details: undefined, isError: false,
    }, ctx);
    expect(restored?.details).toMatchObject({
      "pi-sources": { observations: [{ kind: "document", uri: pathToFileURL(path).href, evidence: "accessed" }] },
    });
  });

  it("HUD 尚未刷新时，tool_call 前从当前分支补齐附件投影再建立读取绑定", async () => {
    const { SourcesController } = await import("../../src/pi/controller.js");
    const agentDir = await mkdtemp(join(tmpdir(), "pi-sources-ctrl3-"));
    cleanups.push(() => rm(agentDir, { recursive: true, force: true }));
    const cwd = join(agentDir, "workspace");
    await mkdir(cwd, { recursive: true });
    const root = join(agentDir, "attachments", "pastes");
    const session = join(root, SESSION_HASH);
    await mkdir(session, { recursive: true });
    const path = join(session, `${UUID}.md`);
    await writeFile(path, "abc");
    const sha = createHash("sha256").update("abc").digest("hex");
    const branch: ProjectionEntry[] = [];
    let leaf: string | null = null;
    const ctx = {
      cwd, mode: "tui" as const, ui: { notify: () => {} },
      sessionManager: { getEntries: () => branch, getBranch: () => branch, getLeafId: () => leaf, getSessionId: () => "session-1" },
    };
    const controller = new SourcesController({
      enabled: true, hud: true, hudIcons: true, includeDiscovered: false,
      adapters: { surf: true, document: true }, denyHosts: [], maxSources: 2000, allowPrivateHosts: false,
    }, { agentDir });
    await controller.onSessionStart(ctx);
    expect(controller.getState().records.size).toBe(0);
    branch.push(userEntry("u1", null, pasteRef(path)), pasteEntry("p1", "u1", "u1", path, sha));
    leaf = "p1";
    await controller.onToolCallAsync({ toolName: "read", toolCallId: "late", input: { path } }, ctx);
    const result = await controller.onToolResultAsync({
      toolName: "read", toolCallId: "late", input: { path },
      content: [{ type: "text", text: "abc" }], details: undefined, isError: false,
    }, ctx);
    expect(result?.details).toMatchObject({
      "pi-sources": { observations: [{ kind: "document", uri: pathToFileURL(path).href, evidence: "accessed" }] },
    });
    expect(controller.getCounts()).toEqual({ total: 1, attached: 1, accessed: 0, cited: 0, discovered: 0 });
  });
});
