import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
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
const SESSION_HASH = createHash("sha256").update("session-1").digest("hex");
const sessionHashes = new Set([SESSION_HASH]);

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

function readResultEntry(
  id: string,
  parentId: string | null,
  uri: string,
  message: Record<string, unknown> = {},
): ProjectionEntry {
  return {
    type: "message", id, parentId,
    message: {
      role: "toolResult", toolName: "read", isError: false,
      content: [{ type: "text", text: "abc" }],
      details: {
        [SOURCE_NAMESPACE]: {
          version: 1,
          observations: [{ kind: "document", uri, evidence: "accessed", adapter: "document" }],
        },
      },
      ...message,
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
    const result = projectBranch(entries, undefined, { leafId: "p1", pasteRoot, pasteSessionHashes: sessionHashes });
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

  it("R06: 当前分支没有 Attached 时拒绝受控 pasteRoot 的通用 document Accessed envelope", () => {
    const result = projectBranch([
      userEntry("u1", null, "no attachment"),
      readResultEntry("r1", "u1", uri),
    ], undefined, { leafId: "r1", pasteRoot, pasteSessionHashes: sessionHashes });
    expect(result.state.records.size).toBe(0);
    expect(result.state.rejectedObservations).toBeGreaterThan(0);
  });

  it("R06: 拒绝 FILE: 大写协议与 symlink 别名路径的受控 pasteRoot Accessed", async () => {
    const base = await mkdtemp(join(tmpdir(), "pi-sources-alias-"));
    cleanups.push(() => rm(base, { recursive: true, force: true }));
    const agentDir = join(base, "agent");
    const pasteRootReal = join(agentDir, "attachments", "pastes");
    await mkdir(join(pasteRootReal, SESSION_HASH), { recursive: true });
    const alias = join(base, "alias");
    await symlink(agentDir, alias);
    const realPath = join(pasteRootReal, SESSION_HASH, `${UUID}.md`);
    const aliasPath = join(alias, "attachments", "pastes", SESSION_HASH, `${UUID}.md`);
    await writeFile(realPath, "abc");
    const upperUri = pathToFileURL(realPath).href.replace(/^file:/, "FILE:");
    const aliasUri = pathToFileURL(aliasPath).href;
    const upper = projectBranch([
      userEntry("u1", null, "no attachment"),
      readResultEntry("r1", "u1", upperUri),
    ], undefined, { leafId: "r1", pasteRoot: pasteRootReal, pasteSessionHashes: sessionHashes });
    expect(upper.state.records.size).toBe(0);
    const aliasResult = projectBranch([
      userEntry("u1", null, "no attachment"),
      readResultEntry("r1", "u1", aliasUri),
    ], undefined, { leafId: "r1", pasteRoot: pasteRootReal, pasteSessionHashes: sessionHashes });
    expect(aliasResult.state.records.size).toBe(0);
  });

  it("R07: 多层中文路径导致 file URI 编码膨胀时 Attached 与 Accessed 仍一致", () => {
    const longRoot = `/tmp/${"中文目录/".repeat(60)}agent/attachments/pastes`;
    const longPath = `${longRoot}/${SESSION_HASH}/${UUID}.md`;
    const longUri = pathToFileURL(longPath).href;
    expect(Buffer.byteLength(longPath, "utf8")).toBeLessThanOrEqual(2048);
    expect(Buffer.byteLength(longUri, "utf8")).toBeGreaterThan(2048);
    const result = projectBranch([
      userEntry("u1", null, pasteRef(longPath)),
      pasteEntry("p1", "u1", "u1", longPath, sha),
      readResultEntry("r1", "p1", longUri),
    ], undefined, { leafId: "r1", pasteRoot: longRoot, pasteSessionHashes: sessionHashes });
    expect(countSources(result.state)).toEqual({ total: 1, attached: 1, accessed: 1, cited: 0, discovered: 0 });
    expect([...result.state.records.values()][0]).toMatchObject({
      uri: longUri,
      localAttachment: { sha256: sha, bytes: 3, lines: 153 },
    });
  });

  it("拒绝伪造引用、祖先缺失、路径逃逸与 root 外路径", () => {
    const missingRef = projectBranch([
      userEntry("u1", null, "no attachment reference"),
      pasteEntry("p1", "u1", "u1", path, sha),
    ], undefined, { leafId: "p1", pasteRoot, pasteSessionHashes: sessionHashes });
    expect(missingRef.state.records.size).toBe(0);
    expect(missingRef.state.rejectedObservations).toBeGreaterThan(0);

    const wrongAncestor = projectBranch([
      userEntry("u1", null, pasteRef(path)),
      pasteEntry("p1", "u1", "other", path, sha),
    ], undefined, { leafId: "p1", pasteRoot, pasteSessionHashes: sessionHashes });
    expect(wrongAncestor.state.records.size).toBe(0);

    const outside = "/tmp/other/attachments/pastes/" + SESSION_HASH + `/${UUID}.md`;
    const escaped = projectBranch([
      userEntry("u1", null, pasteRef(outside)),
      pasteEntry("p1", "u1", "u1", outside, sha),
    ], undefined, { leafId: "p1", pasteRoot, pasteSessionHashes: sessionHashes });
    expect(escaped.state.records.size).toBe(0);

    const traversal = `/tmp/agent/attachments/pastes/${SESSION_HASH}/../../${UUID}.md`;
    const traversalRef = `[Local attachment: paste-${UUID}.md; read path: ${JSON.stringify(traversal)}]`;
    expect(validatePasteAttachmentEntry({ version: 1, userEntryId: "u1", files: [
      { id: UUID, path: traversal, title: "Pasted 153 lines", sha256: sha, bytes: 3, lines: 153, reference: traversalRef },
    ] })).toBeUndefined();
  });

  it("拒绝跨 text block 拼接或将引用与非文本 block 混合的伪造消息", () => {
    const reference = pasteRef(path);
    const split = reference.length / 2;
    const entries: ProjectionEntry[] = [
      {
        type: "message", id: "u1", parentId: null,
        message: {
          role: "user",
          content: [
            { type: "text", text: reference.slice(0, split) },
            { type: "image", mimeType: "image/png", data: "aGVsbG8=" },
            { type: "text", text: reference.slice(split) },
          ],
        },
      },
      pasteEntry("p1", "u1", "u1", path, sha),
    ];
    const result = projectBranch(entries, undefined, { leafId: "p1", pasteRoot, pasteSessionHashes: sessionHashes });
    expect([...result.state.records.values()].filter(record => record.localAttachment)).toHaveLength(0);
    expect(result.state.rejectedObservations).toBeGreaterThan(0);
    const adjacent = projectBranch([
      {
        type: "message", id: "u1", parentId: null,
        message: { role: "user", content: [
          { type: "text", text: reference.slice(0, split) },
          { type: "text", text: reference.slice(split) },
        ] },
      },
      pasteEntry("p1", "u1", "u1", path, sha),
    ], undefined, { leafId: "p1", pasteRoot, pasteSessionHashes: sessionHashes });
    expect(adjacent.state.records.size).toBe(0);
  });

  it("拒绝无关 session 目录的伪造 custom entry，只接受当前或继承会话 hash", () => {
    const unrelated = path.replace(SESSION_HASH, "b".repeat(64));
    const result = projectBranch([
      userEntry("u1", null, pasteRef(unrelated)),
      pasteEntry("p1", "u1", "u1", unrelated, sha),
    ], undefined, { leafId: "p1", pasteRoot, pasteSessionHashes: sessionHashes });
    expect(result.state.records.size).toBe(0);
    expect(result.state.rejectedObservations).toBeGreaterThan(0);
    const ancestorHash = "c".repeat(64);
    const ancestorPath = path.replace(SESSION_HASH, ancestorHash);
    const inherited = projectBranch([
      userEntry("u1", null, pasteRef(ancestorPath)),
      pasteEntry("p1", "u1", "u1", ancestorPath, sha),
    ], undefined, { leafId: "p1", pasteRoot, pasteSessionHashes: new Set([SESSION_HASH, ancestorHash]) });
    expect(inherited.state.records.size).toBe(1);
  });

  it("F08: 受控粘贴 Accessed 必须来自成功且含内容的 read toolResult", () => {
    const entries = (message: Record<string, unknown>): ProjectionEntry[] => [
      userEntry("u1", null, pasteRef(path)),
      pasteEntry("p1", "u1", "u1", path, sha),
      readResultEntry("r1", "p1", uri, message),
    ];
    for (const message of [
      { isError: true },
      { content: [] },
      { content: undefined },
      { toolName: "bash" },
    ]) {
      const result = projectBranch(entries(message), undefined, {
        leafId: "r1", pasteRoot, pasteSessionHashes: sessionHashes,
      });
      expect(countSources(result.state)).toEqual({ total: 1, attached: 1, accessed: 0, cited: 0, discovered: 0 });
      expect(result.state.rejectedObservations).toBeGreaterThan(0);
    }
    const partial = projectBranch(entries({
      content: [{ type: "text", text: "line 1\n\n[Showing lines 1-1 of 10. Use offset=2 to continue.]" }],
    }), undefined, { leafId: "r1", pasteRoot, pasteSessionHashes: sessionHashes });
    expect(countSources(partial.state)).toEqual({ total: 1, attached: 1, accessed: 1, cited: 0, discovered: 0 });
  });

  it("F11: 工作区内 symlink 别名即使使用当前会话 hash 也拒绝无 Attached 的粘贴证据", () => {
    const aliasPath = `/workspace/alias/attachments/pastes/${SESSION_HASH}/${UUID}.md`;
    const result = projectBranch([
      readResultEntry("r1", null, pathToFileURL(aliasPath).href),
    ], undefined, {
      leafId: "r1",
      pasteRoot,
      pasteSessionHashes: sessionHashes,
      workspaceRoots: ["/workspace"],
    });
    expect(result.state.records.size).toBe(0);
    expect(result.state.rejectedObservations).toBeGreaterThan(0);
  });

  it("F11: 空字符串 revision 不得覆盖 Attached 的无 revision 身份", () => {
    const entry = readResultEntry("r1", "p1", uri);
    const message = entry.message as { details: { "pi-sources": { observations: Array<Record<string, unknown>> } } };
    message.details["pi-sources"].observations[0]!.revision = "";
    const result = projectBranch([
      userEntry("u1", null, pasteRef(path)),
      pasteEntry("p1", "u1", "u1", path, sha),
      entry,
    ], undefined, { leafId: "r1", pasteRoot, pasteSessionHashes: sessionHashes });
    const record = [...result.state.records.values()][0]!;
    expect(record.revision).toBeUndefined();
    expect([...record.evidence].sort()).toEqual(["accessed", "attached"]);
  });

  it("F09: 历史投影不随文件系统变化而改变，增量与全量一致", async () => {
    const base = await mkdtemp(join(tmpdir(), "pi-sources-deterministic-"));
    cleanups.push(() => rm(base, { recursive: true, force: true }));
    const agentDir = join(base, "agent");
    const pasteRootFs = join(agentDir, "attachments", "pastes");
    const pastePath = join(pasteRootFs, SESSION_HASH, `${UUID}.md`);
    await mkdir(join(pasteRootFs, SESSION_HASH), { recursive: true });
    await writeFile(pastePath, "abc");
    const workspaceFile = join(base, "notes.md");
    await writeFile(workspaceFile, "workspace");
    const workspaceUri = pathToFileURL(workspaceFile).href;
    const pasteUri = pathToFileURL(pastePath).href;
    const workspaceRead: ProjectionEntry = {
      type: "message", id: "r0", parentId: null,
      message: {
        role: "toolResult", toolName: "read", isError: false,
        content: [{ type: "text", text: "workspace" }],
        details: {
          [SOURCE_NAMESPACE]: {
            version: 1,
            observations: [{ kind: "document", uri: workspaceUri, evidence: "accessed", adapter: "document" }],
          },
        },
      },
    };
    const entries: ProjectionEntry[] = [
      workspaceRead,
      userEntry("u1", "r0", pasteRef(pastePath)),
      pasteEntry("p1", "u1", "u1", pastePath, sha),
      readResultEntry("r1", "p1", pasteUri),
    ];
    const options = { leafId: "r1", pasteRoot: pasteRootFs, pasteSessionHashes: sessionHashes };
    const previous = projectBranch(entries.slice(0, 3), undefined, { ...options, leafId: "p1" }).state;
    const fullBefore = projectBranch(entries, undefined, options);
    expect(countSources(fullBefore.state)).toEqual({ total: 2, attached: 1, accessed: 2, cited: 0, discovered: 0 });

    await rm(workspaceFile);
    await symlink(pastePath, workspaceFile);
    const fullAfter = projectBranch(entries, undefined, options);
    const incrementalAfter = projectBranch(entries, previous, { ...options, lastProjectedEntryId: "p1" });
    expect(fullAfter.state).toEqual(fullBefore.state);
    expect(incrementalAfter.state).toEqual(fullAfter.state);

    await rm(workspaceFile);
    const fullDeleted = projectBranch(entries, undefined, options);
    expect(fullDeleted.state).toEqual(fullBefore.state);
  });

  it("P3: previous 状态 tip 与调用方游标不一致时退回完整重建，不泄漏旧分支", () => {
    const branchA = [
      userEntry("u1", null, pasteRef(path)),
      pasteEntry("p1", "u1", "u1", path, sha),
      readResultEntry("r1", "p1", uri),
    ];
    const previous = projectBranch(branchA, undefined, {
      leafId: "r1", pasteRoot, pasteSessionHashes: sessionHashes,
    }).state;
    const branchB = [
      userEntry("u1", null, "shared root"),
      userEntry("u2", "u1", "other branch"),
    ];
    const result = projectBranch(branchB, previous, {
      leafId: "u2", lastProjectedEntryId: "u1", pasteRoot, pasteSessionHashes: sessionHashes,
    });
    expect(result.mode).toBe("rebuild");
    expect(result.state.records.size).toBe(0);
  });

  it("成功 read 在同一 URI 合并 accessed；重复 entry 幂等；哈希冲突拒绝且不误记 accessed", () => {
    const entries = [
      userEntry("u1", null, pasteRef(path)),
      pasteEntry("p1", "u1", "u1", path, sha),
      pasteEntry("p2", "p1", "u1", path, sha),
      readResultEntry("r1", "p2", uri),
    ];
    const result = projectBranch(entries, undefined, { leafId: "r1", pasteRoot, pasteSessionHashes: sessionHashes });
    expect(result.state.records.size).toBe(1);
    const record = [...result.state.records.values()][0]!;
    expect([...record.evidence].sort()).toEqual(["accessed", "attached"]);
    expect(countSources(result.state)).toEqual({ total: 1, attached: 1, accessed: 1, cited: 0, discovered: 0 });

    const conflictSha = createHash("sha256").update("different").digest("hex");
    const conflict = projectBranch([
      userEntry("u1", null, `${pasteRef(path)}`),
      pasteEntry("p1", "u1", "u1", path, sha),
      pasteEntry("p2", "p1", "u1", path, conflictSha, { sha256: conflictSha }),
    ], undefined, { leafId: "p2", pasteRoot, pasteSessionHashes: sessionHashes });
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
    const full = projectBranch(entries, undefined, { leafId: "r1", pasteRoot, pasteSessionHashes: sessionHashes });
    const first = projectBranch(entries.slice(0, 2), undefined, { leafId: "p1", pasteRoot, pasteSessionHashes: sessionHashes });
    const incremental = projectBranch(entries, first.state, { leafId: "r1", lastProjectedEntryId: "p1", pasteRoot, pasteSessionHashes: sessionHashes });
    expect(incremental.state).toEqual(full.state);
    const fork = projectBranch(entries.slice(0, 2), undefined, { leafId: "p1", pasteRoot, pasteSessionHashes: sessionHashes });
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
    ], undefined, { leafId: "p1", pasteRoot: root, pasteSessionHashes: sessionHashes }).state;
    return { agentDir, root, path, sha, state };
  }

  it("只对当前分支已验证记录的确切路径建立绑定，读取前后哈希一致才返回成功", async () => {
    const f = await fixture();
    const ok = await createPasteReadBinding(f.path, { agentDir: f.agentDir, state: f.state });
    expect(ok.ok).toBe(true);
    if (!ok.ok) throw new Error("expected binding");
    expect(ok.binding.sha256).toBe(f.sha);
    expect(await confirmPasteReadBinding(ok.binding)).toBe(true);
    await writeFile(f.path, "changed");
    expect(await confirmPasteReadBinding(ok.binding)).toBe(false);
    const changed = await createPasteReadBinding(f.path, { agentDir: f.agentDir, state: f.state });
    expect(changed).toMatchObject({ ok: false, reason: "changed" });
  });

  it("正常受控文件可通过 agentDir 绑定，并拒绝 attachments 上级符号链接", async () => {
    const f = await fixture();
    expect(await createPasteReadBinding(f.path, { agentDir: f.agentDir, state: f.state })).toMatchObject({ ok: true });
    const evil = await mkdtemp(join(tmpdir(), "pi-sources-evil-"));
    cleanups.push(() => rm(evil, { recursive: true, force: true }));
    await symlink(join(f.agentDir, "attachments"), join(evil, "attachments"));
    const evilRoot = join(evil, "attachments", "pastes");
    const evilPath = join(evilRoot, SESSION_HASH, `${UUID}.md`);
    const evilState = projectBranch([
      userEntry("u1", null, pasteRef(evilPath)),
      pasteEntry("p1", "u1", "u1", evilPath, f.sha),
    ], undefined, { leafId: "p1", pasteRoot: evilRoot, pasteSessionHashes: sessionHashes }).state;
    expect(await createPasteReadBinding(evilPath, { agentDir: evil, state: evilState }))
      .toMatchObject({ ok: false, reason: "symlink" });
  });

  it("拒绝 root 外路径、symlink、未附着路径和缺失文件", async () => {
    const f = await fixture();
    const outside = join(f.agentDir, "outside.md");
    await writeFile(outside, "abc");
    expect(await createPasteReadBinding(outside, { agentDir: f.agentDir, state: f.state })).toMatchObject({ ok: false });
    const linkDir = join(f.root, "b".repeat(64));
    await mkdir(linkDir, { recursive: true });
    const link = join(linkDir, `${UUID}.md`);
    await symlink(f.path, link);
    const linkState = projectBranch([
      userEntry("u1", null, `[Local attachment: paste-${UUID}.md; read path: ${JSON.stringify(link)}]`),
      pasteEntry("p1", "u1", "u1", link, f.sha),
    ], undefined, {
      leafId: "p1", pasteRoot: f.root, pasteSessionHashes: new Set([SESSION_HASH, "b".repeat(64)]),
    }).state;
    expect(await createPasteReadBinding(link, { agentDir: f.agentDir, state: linkState }))
      .toMatchObject({ ok: false, reason: "symlink" });
    const other = join(join(f.root, SESSION_HASH), "22222222-2222-4222-8222-222222222222.md");
    await writeFile(other, "abc");
    expect(await createPasteReadBinding(other, { agentDir: f.agentDir, state: f.state })).toMatchObject({ ok: false, reason: "not_attached" });
    await rm(f.path);
    expect(await createPasteReadBinding(f.path, { agentDir: f.agentDir, state: f.state })).toMatchObject({ ok: false, reason: "missing" });
  });

  it.skipIf(process.platform === "win32")("受控粘贴文件为 FIFO 时快速拒绝且不阻塞", async () => {
    const f = await fixture();
    await rm(f.path);
    execFileSync("mkfifo", [f.path]);
    const started = Date.now();
    expect(await createPasteReadBinding(f.path, { agentDir: f.agentDir, state: f.state }))
      .toMatchObject({ ok: false, reason: "not_regular_file" });
    expect(Date.now() - started).toBeLessThan(1000);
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

  it("F11: 普通工作区同形 attachments/pastes 路径仍投影为普通 Document", async () => {
    const { SourcesController } = await import("../../src/pi/controller.js");
    const base = await mkdtemp(join(tmpdir(), "pi-sources-workspace-shape-"));
    cleanups.push(() => rm(base, { recursive: true, force: true }));
    const agentDir = join(base, "agent");
    const workspace = join(base, "workspace");
    const workspaceFile = join(workspace, "attachments", "pastes", "a".repeat(64), `${UUID}.md`);
    await mkdir(join(workspace, "attachments", "pastes", "a".repeat(64)), { recursive: true });
    await writeFile(workspaceFile, "workspace notes");
    const uri = pathToFileURL(workspaceFile).href;
    const entries: ProjectionEntry[] = [{
      type: "message", id: "r1", parentId: null,
      message: {
        role: "toolResult", toolName: "read", isError: false,
        content: [{ type: "text", text: "workspace notes" }],
        details: {
          [SOURCE_NAMESPACE]: {
            version: 1,
            observations: [{ kind: "document", uri, evidence: "accessed", adapter: "document" }],
          },
        },
      },
    }];
    const ctx = {
      cwd: workspace, mode: "tui" as const, ui: { notify: () => {} },
      sessionManager: { getEntries: () => entries, getBranch: () => entries, getLeafId: () => "r1", getSessionId: () => "session-1" },
    };
    const controller = new SourcesController({
      enabled: true, hud: true, hudIcons: true, includeDiscovered: false,
      adapters: { surf: true, document: true }, denyHosts: [], maxSources: 2000, allowPrivateHosts: false,
    }, { agentDir });
    await controller.onSessionStart(ctx);
    expect(countSources(controller.getState())).toEqual({ total: 1, attached: 0, accessed: 1, cited: 0, discovered: 0 });
    expect(controller.getState().rejectedObservations).toBe(0);
  });

  it("P1: macOS 大小写别名路径不能绕过受控 pasteRoot 通道", async () => {
    const { SourcesController } = await import("../../src/pi/controller.js");
    const base = await mkdtemp(join(tmpdir(), "pi-sources-case-alias-"));
    cleanups.push(() => rm(base, { recursive: true, force: true }));
    const agentDir = join(base, "Agent");
    const workspace = base;
    const pasteRoot = join(agentDir, "attachments", "pastes");
    await mkdir(join(pasteRoot, SESSION_HASH), { recursive: true });
    const realPath = join(pasteRoot, SESSION_HASH, `${UUID}.md`);
    await writeFile(realPath, "abc");
    const altPath = join(base, "agent", "attachments", "pastes", SESSION_HASH, `${UUID}.md`);
    if (!existsSync(altPath)) return;
    const ctx = {
      cwd: workspace, mode: "tui" as const, ui: { notify: () => {} },
      sessionManager: { getEntries: () => [], getBranch: () => [], getLeafId: () => null, getSessionId: () => "session-1" },
    };
    const controller = new SourcesController({
      enabled: true, hud: true, hudIcons: true, includeDiscovered: false,
      adapters: { surf: true, document: true }, denyHosts: [], maxSources: 2000, allowPrivateHosts: false,
    }, { agentDir });
    await controller.onSessionStart(ctx);
    const call = { toolName: "read", toolCallId: "t1", input: { path: altPath } };
    await controller.onToolCallAsync(call, ctx);
    const result = await controller.onToolResultAsync({
      ...call, content: [{ type: "text", text: "abc" }], details: undefined, isError: false,
    }, ctx);
    expect(result).toBeUndefined();
    expect(controller.getCounts()).toEqual({ total: 0, attached: 0, accessed: 0, cited: 0, discovered: 0 });
  });

  it("F11: 受控根路径别名仍拒绝无 Attached 的粘贴证据", async () => {
    const { SourcesController } = await import("../../src/pi/controller.js");
    const base = await mkdtemp(join(tmpdir(), "pi-sources-root-alias-"));
    cleanups.push(() => rm(base, { recursive: true, force: true }));
    const agentDir = join(base, "agent");
    const workspace = join(base, "workspace");
    await mkdir(workspace, { recursive: true });
    const pasteRoot = join(agentDir, "attachments", "pastes");
    await mkdir(join(pasteRoot, SESSION_HASH), { recursive: true });
    const realPath = join(pasteRoot, SESSION_HASH, `${UUID}.md`);
    await writeFile(realPath, "abc");
    const alias = join(base, "alias");
    await symlink(agentDir, alias);
    const aliasPath = join(alias, "attachments", "pastes", SESSION_HASH, `${UUID}.md`);
    const uri = pathToFileURL(aliasPath).href;
    const entries: ProjectionEntry[] = [{
      type: "message", id: "r1", parentId: null,
      message: {
        role: "toolResult", toolName: "read", isError: false,
        content: [{ type: "text", text: "abc" }],
        details: {
          [SOURCE_NAMESPACE]: {
            version: 1,
            observations: [{ kind: "document", uri, evidence: "accessed", adapter: "document" }],
          },
        },
      },
    }];
    const ctx = {
      cwd: workspace, mode: "tui" as const, ui: { notify: () => {} },
      sessionManager: { getEntries: () => entries, getBranch: () => entries, getLeafId: () => "r1", getSessionId: () => "session-1" },
    };
    const controller = new SourcesController({
      enabled: true, hud: true, hudIcons: true, includeDiscovered: false,
      adapters: { surf: true, document: true }, denyHosts: [], maxSources: 2000, allowPrivateHosts: false,
    }, { agentDir });
    await controller.onSessionStart(ctx);
    expect(countSources(controller.getState())).toEqual({ total: 0, attached: 0, accessed: 0, cited: 0, discovered: 0 });
    expect(controller.getState().rejectedObservations).toBeGreaterThan(0);
  });

  it("P3: 父会话文件缺失且 sessionId 含下划线时仍按完整 ID 回退继承", async () => {
    const { SourcesController } = await import("../../src/pi/controller.js");
    const agentDir = await mkdtemp(join(tmpdir(), "pi-sources-fork-underscore-"));
    cleanups.push(() => rm(agentDir, { recursive: true, force: true }));
    const parentId = "my_custom_session_id";
    const parentHash = createHash("sha256").update(parentId).digest("hex");
    const root = join(agentDir, "attachments", "pastes");
    const path = join(root, parentHash, `${UUID}.md`);
    await mkdir(join(root, parentHash), { recursive: true });
    await writeFile(path, "abc");
    const sha = createHash("sha256").update("abc").digest("hex");
    const branch = [userEntry("u1", null, pasteRef(path)), pasteEntry("p1", "u1", "u1", path, sha)];
    const ctx = {
      cwd: agentDir, mode: "tui" as const, ui: { notify: () => {} },
      sessionManager: {
        getEntries: () => branch, getBranch: () => branch, getLeafId: () => "p1", getSessionId: () => "fork-session",
        getHeader: () => ({ type: "session", id: "fork-session", parentSession: join(agentDir, `2026-12-30T00-00-00-000Z_${parentId}.jsonl`) }),
      },
    };
    const controller = new SourcesController({
      enabled: true, hud: true, hudIcons: true, includeDiscovered: false,
      adapters: { surf: true, document: true }, denyHosts: [], maxSources: 2000, allowPrivateHosts: false,
    }, { agentDir });
    await controller.onSessionStart(ctx);
    expect(controller.getCounts()).toEqual({ total: 1, attached: 1, accessed: 0, cited: 0, discovered: 0 });
  });

  it("fork 通过 header.parentSession 继承祖先会话目录附件，但拒绝无关目录", async () => {
    const { SourcesController } = await import("../../src/pi/controller.js");
    const agentDir = await mkdtemp(join(tmpdir(), "pi-sources-fork-"));
    cleanups.push(() => rm(agentDir, { recursive: true, force: true }));
    const parentSessionId = "parent-session";
    const parentHash = createHash("sha256").update(parentSessionId).digest("hex");
    const parentFile = join(agentDir, "2026-12-30T00-00-00-000Z_parent-session.jsonl");
    await writeFile(parentFile, JSON.stringify({ type: "session", id: parentSessionId, timestamp: "2026-12-30T00:00:00.000Z", cwd: agentDir }) + "\n");
    const root = join(agentDir, "attachments", "pastes");
    const session = join(root, parentHash);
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
      sessionManager: {
        getEntries: () => branch, getBranch: () => branch, getLeafId: () => "p1", getSessionId: () => "session-1",
        getHeader: () => ({ type: "session", id: "session-1", parentSession: parentFile }),
      },
    };
    const controller = new SourcesController({
      enabled: true, hud: true, hudIcons: true, includeDiscovered: false,
      adapters: { surf: true, document: true }, denyHosts: [], maxSources: 2000, allowPrivateHosts: false,
    }, { agentDir });
    await controller.onSessionStart(ctx);
    expect(controller.getCounts()).toEqual({ total: 1, attached: 1, accessed: 0, cited: 0, discovered: 0 });
    const unrelated = join(root, "b".repeat(64), `${UUID}.md`);
    await mkdir(join(root, "b".repeat(64)), { recursive: true });
    await writeFile(unrelated, "abc");
    const unrelatedBranch = [
      userEntry("u2", null, pasteRef(unrelated)),
      pasteEntry("p2", "u2", "u2", unrelated, sha),
    ];
    const unrelatedCtx = {
      ...ctx,
      sessionManager: { ...ctx.sessionManager, getEntries: () => unrelatedBranch, getBranch: () => unrelatedBranch, getLeafId: () => "p2" },
    };
    const second = new SourcesController({
      enabled: true, hud: true, hudIcons: true, includeDiscovered: false,
      adapters: { surf: true, document: true }, denyHosts: [], maxSources: 2000, allowPrivateHosts: false,
    }, { agentDir });
    await second.onSessionStart(unrelatedCtx);
    expect(second.getCounts().total).toBe(0);
  });

  it.skipIf(process.platform === "win32")("父会话路径为 FIFO 时不阻塞会话初始化并安全降级", async () => {
    const { SourcesController } = await import("../../src/pi/controller.js");
    const agentDir = await mkdtemp(join(tmpdir(), "pi-sources-parent-fifo-"));
    cleanups.push(() => rm(agentDir, { recursive: true, force: true }));
    const parentFifo = join(agentDir, "parent.jsonl");
    execFileSync("mkfifo", [parentFifo]);
    const ctx = {
      cwd: agentDir, mode: "tui" as const, ui: { notify: () => {} },
      sessionManager: {
        getEntries: () => [], getBranch: () => [], getLeafId: () => null, getSessionId: () => "session-1",
        getHeader: () => ({ type: "session", id: "session-1", parentSession: parentFifo }),
      },
    };
    const controller = new SourcesController({
      enabled: true, hud: true, hudIcons: true, includeDiscovered: false,
      adapters: { surf: true, document: true }, denyHosts: [], maxSources: 2000, allowPrivateHosts: false,
    }, { agentDir });
    await controller.onSessionStart(ctx);
    expect(controller.getCounts().total).toBe(0);
  });

  it("位于 pasteRoot 内但未附着的文件不回退普通工作区 document 通道", async () => {
    const { SourcesController } = await import("../../src/pi/controller.js");
    const agentDir = await mkdtemp(join(tmpdir(), "pi-sources-ctrl5-"));
    cleanups.push(() => rm(agentDir, { recursive: true, force: true }));
    const root = join(agentDir, "attachments", "pastes");
    const session = join(root, SESSION_HASH);
    await mkdir(session, { recursive: true });
    const path = join(session, `${UUID}.md`);
    await writeFile(path, "abc");
    const branch: ProjectionEntry[] = [];
    const ctx = {
      cwd: agentDir, mode: "tui" as const, ui: { notify: () => {} },
      sessionManager: { getEntries: () => branch, getBranch: () => branch, getLeafId: () => null, getSessionId: () => "session-1" },
    };
    const controller = new SourcesController({
      enabled: true, hud: true, hudIcons: true, includeDiscovered: false,
      adapters: { surf: true, document: true }, denyHosts: [], maxSources: 2000, allowPrivateHosts: false,
    }, { agentDir });
    await controller.onSessionStart(ctx);
    await controller.onToolCallAsync({ toolName: "read", toolCallId: "t1", input: { path } }, ctx);
    const result = await controller.onToolResultAsync({
      toolName: "read", toolCallId: "t1", input: { path },
      content: [{ type: "text", text: "abc" }], details: undefined, isError: false,
    }, ctx);
    expect(result).toBeUndefined();
    expect(controller.getCounts()).toEqual({ total: 0, attached: 0, accessed: 0, cited: 0, discovered: 0 });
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

  it("R08/R09: read 结果缺失内容不产生 Accessed，合法部分读取仍产生 Accessed", async () => {
    const { SourcesController } = await import("../../src/pi/controller.js");
    const agentDir = await mkdtemp(join(tmpdir(), "pi-sources-ctrl6-"));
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
    const empty = await controller.onToolResultAsync({
      ...call, content: [], details: undefined, isError: false,
    }, ctx);
    expect(empty).toBeUndefined();
    const partialCall = { ...call, toolCallId: "t2" };
    await controller.onToolCallAsync(partialCall, ctx);
    const partial = await controller.onToolResultAsync({
      ...partialCall,
      content: [{ type: "text", text: "line 1\n\n[Showing lines 1-1 of 10. Use offset=2 to continue.]" }],
      details: undefined,
      isError: false,
    }, ctx);
    expect(partial?.details).toMatchObject({
      "pi-sources": { observations: [{ kind: "document", uri: pathToFileURL(path).href, evidence: "accessed", adapter: "document" }] },
    });
  });

  it("R04/R05: read 绑定在分支切换及异步校验期间切分支后失效，不产生旧分支 Accessed", async () => {
    const { SourcesController } = await import("../../src/pi/controller.js");
    const agentDir = await mkdtemp(join(tmpdir(), "pi-sources-ctrl7-"));
    cleanups.push(() => rm(agentDir, { recursive: true, force: true }));
    const cwd = join(agentDir, "workspace");
    await mkdir(cwd, { recursive: true });
    const root = join(agentDir, "attachments", "pastes");
    const session = join(root, SESSION_HASH);
    await mkdir(session, { recursive: true });
    const path = join(session, `${UUID}.md`);
    await writeFile(path, "abc");
    const sha = createHash("sha256").update("abc").digest("hex");
    const branchA: ProjectionEntry[] = [
      userEntry("u1", null, pasteRef(path)),
      pasteEntry("p1", "u1", "u1", path, sha),
    ];
    const branchB: ProjectionEntry[] = [userEntry("u2", null, "other branch")];
    let branch = branchA;
    let leaf: string | null = "p1";
    const ctx = {
      cwd, mode: "tui" as const, ui: { notify: () => {} },
      sessionManager: {
        getEntries: () => [...branchA, ...branchB],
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
    await controller.onToolCallAsync({ toolName: "read", toolCallId: "t1", input: { path } }, ctx);
    branch = branchB;
    leaf = "u2";
    await controller.refresh(ctx);
    const stale = await controller.onToolResultAsync({
      toolName: "read", toolCallId: "t1", input: { path },
      content: [{ type: "text", text: "abc" }], details: undefined, isError: false,
    }, ctx);
    expect(stale).toBeUndefined();
    expect(controller.getCounts()).toEqual({ total: 0, attached: 0, accessed: 0, cited: 0, discovered: 0 });

    branch = branchA;
    leaf = "p1";
    await controller.refresh(ctx);
    await controller.onToolCallAsync({ toolName: "read", toolCallId: "t2", input: { path } }, ctx);
    const pending = controller.onToolResultAsync({
      toolName: "read", toolCallId: "t2", input: { path },
      content: [{ type: "text", text: "abc" }], details: undefined, isError: false,
    }, ctx);
    branch = branchB;
    leaf = "u2";
    await controller.refresh(ctx);
    expect(await pending).toBeUndefined();
    expect(controller.getCounts()).toEqual({ total: 0, attached: 0, accessed: 0, cited: 0, discovered: 0 });
  });

  it("pasteBindingCurrent 在 refresh 被并发分支切换打断时 fail closed", async () => {
    const { SourcesController } = await import("../../src/pi/controller.js");
    const agentDir = await mkdtemp(join(tmpdir(), "pi-sources-ctrl9-"));
    cleanups.push(() => rm(agentDir, { recursive: true, force: true }));
    const cwd = join(agentDir, "workspace");
    await mkdir(cwd, { recursive: true });
    const root = join(agentDir, "attachments", "pastes");
    const session = join(root, SESSION_HASH);
    await mkdir(session, { recursive: true });
    const path = join(session, `${UUID}.md`);
    await writeFile(path, "abc");
    const sha = createHash("sha256").update("abc").digest("hex");
    const branchA: ProjectionEntry[] = [
      userEntry("u1", null, pasteRef(path)),
      pasteEntry("p1", "u1", "u1", path, sha),
    ];
    const branchB: ProjectionEntry[] = [
      userEntry("u2", null, "other branch"),
      {
        type: "message", id: "a2", parentId: "u2",
        message: { role: "assistant", content: [{ type: "text", text: "hi" }] },
      },
    ];
    const branchC: ProjectionEntry[] = [
      userEntry("u3", null, "third branch"),
      {
        type: "message", id: "a3", parentId: "u3",
        message: { role: "assistant", content: [{ type: "text", text: "hi" }] },
      },
    ];
    let branch = branchA;
    let leaf: string | null = "p1";
    const ctx = {
      cwd, mode: "tui" as const, ui: { notify: () => {} },
      sessionManager: {
        getEntries: () => [...branchA, ...branchB, ...branchC],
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
    await controller.onToolCallAsync({ toolName: "read", toolCallId: "t1", input: { path } }, ctx);
    const internals = controller as unknown as {
      loadAssistantLinks: () => Promise<(content: unknown, options: never) => unknown[]>;
    };
    const original = internals.loadAssistantLinks.bind(controller);
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    internals.loadAssistantLinks = async () => {
      started.resolve();
      await release.promise;
      return original();
    };
    branch = branchB;
    leaf = "a2";
    const pending = controller.onToolResultAsync({
      toolName: "read", toolCallId: "t1", input: { path },
      content: [{ type: "text", text: "abc" }], details: undefined, isError: false,
    }, ctx);
    await started.promise;
    branch = branchC;
    leaf = "a3";
    release.resolve();
    expect(await pending).toBeUndefined();
  });

  it("session_tree 使 pending paste read binding 作废", async () => {
    const { SourcesController } = await import("../../src/pi/controller.js");
    const agentDir = await mkdtemp(join(tmpdir(), "pi-sources-ctrl8-"));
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
    await controller.onToolCallAsync({ toolName: "read", toolCallId: "t1", input: { path } }, ctx);
    const onSessionTree = (controller as unknown as {
      onSessionTree?: (context: unknown) => Promise<void>;
    }).onSessionTree;
    expect(onSessionTree).toBeTypeOf("function");
    await onSessionTree?.call(controller, ctx);
    const result = await controller.onToolResultAsync({
      toolName: "read", toolCallId: "t1", input: { path },
      content: [{ type: "text", text: "abc" }], details: undefined, isError: false,
    }, ctx);
    expect(result).toBeUndefined();
    expect(controller.getCounts()).toEqual({ total: 1, attached: 1, accessed: 0, cited: 0, discovered: 0 });
  });
});
