import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type * as ReadBindingModule from "../../src/pi/read-binding.js";

type CreatePasteBinding = typeof ReadBindingModule.createPasteReadBinding;
type ConfirmPasteBinding = typeof ReadBindingModule.confirmPasteReadBinding;

const hooks = vi.hoisted(() => ({
  create: undefined as undefined | ((actual: CreatePasteBinding, ...args: Parameters<CreatePasteBinding>) => ReturnType<CreatePasteBinding>),
  confirm: undefined as undefined | ((actual: ConfirmPasteBinding, ...args: Parameters<ConfirmPasteBinding>) => ReturnType<ConfirmPasteBinding>),
}));

vi.mock("../../src/pi/read-binding.js", async (importOriginal) => {
  const actual = await importOriginal<typeof ReadBindingModule>();
  return {
    ...actual,
    createPasteReadBinding: (...args: Parameters<CreatePasteBinding>) =>
      hooks.create ? hooks.create(actual.createPasteReadBinding, ...args) : actual.createPasteReadBinding(...args),
    confirmPasteReadBinding: (...args: Parameters<ConfirmPasteBinding>) =>
      hooks.confirm ? hooks.confirm(actual.confirmPasteReadBinding, ...args) : actual.confirmPasteReadBinding(...args),
  };
});

import { PASTE_CUSTOM_TYPE, serializePasteReference } from "../../src/adapters/paste.js";
import type { ProjectionEntry } from "../../src/core/projection.js";
import type { SessionContextLike, SourcesController as SourcesControllerType } from "../../src/pi/controller.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  hooks.create = undefined;
  hooks.confirm = undefined;
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const UUID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "session-1";
const SESSION_HASH = createHash("sha256").update(SESSION_ID).digest("hex");

function pasteRef(path: string): string {
  return serializePasteReference(UUID, path);
}

function userEntry(id: string, parentId: string | null, text: string): ProjectionEntry {
  return {
    type: "message", id, parentId,
    message: { role: "user", content: [{ type: "text", text }] },
  };
}

function assistantEntry(id: string, parentId: string | null): ProjectionEntry {
  return {
    type: "message", id, parentId,
    message: { role: "assistant", content: [{ type: "text", text: "ok" }] },
  };
}

function pasteEntry(id: string, parentId: string | null, userEntryId: string, path: string, sha256: string): ProjectionEntry {
  return {
    type: "custom", id, parentId, customType: PASTE_CUSTOM_TYPE,
    data: {
      version: 1, userEntryId,
      files: [{
        id: UUID, path, title: "Pasted 153 lines", sha256, bytes: 3, lines: 153,
        reference: pasteRef(path),
      }],
    },
  };
}

async function fixture(start = true) {
  const { SourcesController } = await import("../../src/pi/controller.js");
  const agentDir = await mkdtemp(join(tmpdir(), "pi-sources-lifecycle-"));
  cleanups.push(() => rm(agentDir, { recursive: true, force: true }));
  const root = join(agentDir, "attachments", "pastes");
  const session = join(root, SESSION_HASH);
  await mkdir(session, { recursive: true });
  const path = join(session, `${UUID}.md`);
  await writeFile(path, "abc");
  const sha = createHash("sha256").update("abc").digest("hex");
  const user = userEntry("u1", null, `分析 ${pasteRef(path)}`);
  const paste = pasteEntry("p1", "u1", "u1", path, sha);
  let branch: ProjectionEntry[] = [user, paste];
  let leaf: string | null = "p1";
  const all = new Map<string, ProjectionEntry>();
  const setBranch = (entries: ProjectionEntry[], nextLeaf: string | null): void => {
    branch = entries;
    leaf = nextLeaf;
    for (const entry of entries) all.set(entry.id, entry);
  };
  setBranch([user, paste], "p1");
  const ctx: SessionContextLike = {
    cwd: agentDir,
    mode: "tui",
    ui: { notify: () => {} },
    sessionManager: {
      getEntries: () => [...all.values()],
      getBranch: () => branch,
      getLeafId: () => leaf,
      getSessionId: () => SESSION_ID,
    },
  };
  const controller = new SourcesController({
    enabled: true, hud: true, hudIcons: true, includeDiscovered: false,
    adapters: { surf: true, document: true }, denyHosts: [], maxSources: 2000, allowPrivateHosts: false,
  }, { agentDir });
  if (start) await controller.onSessionStart(ctx);
  const todo = userEntry("u2", "p1", "后续说明");
  const sibling = assistantEntry("b1", "p1");
  return { controller, ctx, path, user, paste, todo, sibling, setBranch };
}

function readCall(toolCallId = "t1") {
  return { toolName: "read", toolCallId, input: { path: "" } };
}

describe("local paste async lifecycle", () => {
  it("F06: session_tree during binding creation invalidates the pending read", async () => {
    const f = await fixture();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    hooks.create = async (actual, ...args) => {
      started.resolve();
      await release.promise;
      return actual(...args);
    };
    const call = { ...readCall("t1"), input: { path: f.path } };
    const pendingCall = f.controller.onToolCallAsync(call, f.ctx);
    await started.promise;
    f.setBranch([f.user, f.paste, f.todo], "u2");
    await f.controller.onSessionTree(f.ctx);
    release.resolve();
    await pendingCall;
    hooks.create = undefined;
    const result = await f.controller.onToolResultAsync({
      ...call,
      content: [{ type: "text", text: "abc" }],
      details: undefined,
      isError: false,
    }, f.ctx);
    expect(result).toBeUndefined();
    expect(f.controller.getCounts()).toEqual({ total: 1, attached: 1, accessed: 0, cited: 0, discovered: 0 });
  });

  it("F06: session_tree during read result confirmation invalidates the evidence", async () => {
    const f = await fixture();
    const call = { ...readCall("t1"), input: { path: f.path } };
    await f.controller.onToolCallAsync(call, f.ctx);
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    hooks.confirm = async (actual, ...args) => {
      started.resolve();
      await release.promise;
      return actual(...args);
    };
    const pendingResult = f.controller.onToolResultAsync({
      ...call,
      content: [{ type: "text", text: "abc" }],
      details: undefined,
      isError: false,
    }, f.ctx);
    await started.promise;
    f.setBranch([f.user, f.paste, f.todo], "u2");
    await f.controller.onSessionTree(f.ctx);
    release.resolve();
    expect(await pendingResult).toBeUndefined();
    hooks.confirm = undefined;
    expect(f.controller.getCounts()).toEqual({ total: 1, attached: 1, accessed: 0, cited: 0, discovered: 0 });
  });

  it("F06: sibling branch sharing the same local attachment rejects the old binding", async () => {
    const f = await fixture();
    const a1 = assistantEntry("a1", "p1");
    f.setBranch([f.user, f.paste, a1], "a1");
    await f.controller.refresh(f.ctx);
    const call = { ...readCall("t1"), input: { path: f.path } };
    await f.controller.onToolCallAsync(call, f.ctx);
    f.setBranch([f.user, f.paste, f.sibling], "b1");
    await f.controller.refresh(f.ctx);
    const result = await f.controller.onToolResultAsync({
      ...call,
      content: [{ type: "text", text: "abc" }],
      details: undefined,
      isError: false,
    }, f.ctx);
    expect(result).toBeUndefined();
    expect(f.controller.getCounts()).toEqual({ total: 1, attached: 1, accessed: 0, cited: 0, discovered: 0 });
  });

  it("F10: early refresh during session hash collection cannot cache rejected paste", async () => {
    const f = await fixture(false);
    const internals = f.controller as unknown as {
      collectPasteSessionHashes: (ctx: SessionContextLike) => Promise<Set<string>>;
    };
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    internals.collectPasteSessionHashes = async () => {
      started.resolve();
      await release.promise;
      return new Set([SESSION_HASH]);
    };
    const start = f.controller.onSessionStart(f.ctx);
    await started.promise;
    const early = await f.controller.refresh(f.ctx);
    expect(early.mode).toBe("unchanged");
    expect(f.controller.getCounts().attached).toBe(0);
    release.resolve();
    await start;
    expect(f.controller.getCounts()).toEqual({ total: 1, attached: 1, accessed: 0, cited: 0, discovered: 0 });
  });

  it("F10: fork parent-header read delay cannot cache rejected inherited paste", async () => {
    const { SourcesController } = await import("../../src/pi/controller.js");
    const agentDir = await mkdtemp(join(tmpdir(), "pi-sources-fork-ready-"));
    cleanups.push(() => rm(agentDir, { recursive: true, force: true }));
    const parentSessionId = "parent-session";
    const parentHash = createHash("sha256").update(parentSessionId).digest("hex");
    const parentFile = join(agentDir, "2026-12-30T00-00-00-000Z_parent-session.jsonl");
    await writeFile(parentFile, JSON.stringify({ type: "session", id: parentSessionId, timestamp: "2026-12-30T00:00:00.000Z", cwd: agentDir }) + "\n");
    const root = join(agentDir, "attachments", "pastes");
    const path = join(root, parentHash, `${UUID}.md`);
    await mkdir(join(root, parentHash), { recursive: true });
    await writeFile(path, "abc");
    const sha = createHash("sha256").update("abc").digest("hex");
    const branch = [userEntry("u1", null, pasteRef(path)), pasteEntry("p1", "u1", "u1", path, sha)];
    const ctx: SessionContextLike = {
      cwd: agentDir,
      mode: "tui",
      ui: { notify: () => {} },
      sessionManager: {
        getEntries: () => branch,
        getBranch: () => branch,
        getLeafId: () => "p1",
        getSessionId: () => "session-1",
        getHeader: () => ({ type: "session", id: "session-1", parentSession: parentFile }),
      },
    };
    const controller = new SourcesController({
      enabled: true, hud: true, hudIcons: true, includeDiscovered: false,
      adapters: { surf: true, document: true }, denyHosts: [], maxSources: 2000, allowPrivateHosts: false,
    }, { agentDir });
    const internals = controller as unknown as {
      collectPasteSessionHashes: (ctx: SessionContextLike, sessionId: string) => Promise<Set<string>>;
    };
    const original = internals.collectPasteSessionHashes.bind(controller);
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    internals.collectPasteSessionHashes = async (context, sessionId) => {
      started.resolve();
      await release.promise;
      return original(context, sessionId);
    };
    const start = controller.onSessionStart(ctx);
    await started.promise;
    const early = await controller.refresh(ctx);
    expect(early.mode).toBe("unchanged");
    expect(controller.getCounts().attached).toBe(0);
    release.resolve();
    await start;
    expect(controller.getCounts()).toEqual({ total: 1, attached: 1, accessed: 0, cited: 0, discovered: 0 });
  });

  it("F10: tool events wait for initialization instead of missing paste evidence", async () => {
    const f = await fixture(false);
    const internals = f.controller as unknown as {
      collectPasteSessionHashes: (ctx: SessionContextLike) => Promise<Set<string>>;
    };
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    internals.collectPasteSessionHashes = async () => {
      started.resolve();
      await release.promise;
      return new Set([SESSION_HASH]);
    };
    const start = f.controller.onSessionStart(f.ctx);
    await started.promise;
    let callSettled = false;
    const call = { ...readCall("t1"), input: { path: f.path } };
    const pendingCall = f.controller.onToolCallAsync(call, f.ctx).then(() => { callSettled = true; });
    await Promise.resolve();
    expect(callSettled).toBe(false);
    release.resolve();
    await start;
    await pendingCall;
    const result = await f.controller.onToolResultAsync({
      ...call,
      content: [{ type: "text", text: "abc" }],
      details: undefined,
      isError: false,
    }, f.ctx);
    expect(result?.details).toMatchObject({
      "pi-sources": { observations: [{ kind: "document", evidence: "accessed", adapter: "document" }] },
    });
  });

  it("F07: stale fork initialization cannot overwrite the new session attachment hashes", async () => {
    const { SourcesController } = await import("../../src/pi/controller.js");
    const agentDir = await mkdtemp(join(tmpdir(), "pi-sources-race-init-"));
    cleanups.push(() => rm(agentDir, { recursive: true, force: true }));
    const root = join(agentDir, "attachments", "pastes");
    const hashB = createHash("sha256").update("session-B").digest("hex");
    const pathB = join(root, hashB, `${UUID}.md`);
    await mkdir(join(root, hashB), { recursive: true });
    await writeFile(pathB, "abc");
    const sha = createHash("sha256").update("abc").digest("hex");
    const branchB1 = [userEntry("u1", null, pasteRef(pathB)), pasteEntry("p1", "u1", "u1", pathB, sha)];
    const branchB2 = [userEntry("u2", null, pasteRef(pathB)), pasteEntry("p2", "u2", "u2", pathB, sha)];
    let branchB: ProjectionEntry[] = branchB1;
    let leafB: string | null = "p1";
    const ctxA: SessionContextLike = {
      cwd: agentDir,
      mode: "tui",
      ui: { notify: () => {} },
      sessionManager: {
        getEntries: () => [], getBranch: () => [], getLeafId: () => null, getSessionId: () => "session-A",
        getHeader: () => ({ type: "session", id: "session-A" }),
      },
    };
    const ctxB: SessionContextLike = {
      cwd: agentDir,
      mode: "tui",
      ui: { notify: () => {} },
      sessionManager: {
        getEntries: () => branchB, getBranch: () => branchB, getLeafId: () => leafB, getSessionId: () => "session-B",
        getHeader: () => ({ type: "session", id: "session-B" }),
      },
    };
    const controller: SourcesControllerType = new SourcesController({
      enabled: true, hud: true, hudIcons: true, includeDiscovered: false,
      adapters: { surf: true, document: true }, denyHosts: [], maxSources: 2000, allowPrivateHosts: false,
    }, { agentDir });
    const internals = controller as unknown as {
      collectPasteSessionHashes: (ctx: SessionContextLike, sessionId?: string) => Promise<Set<string>>;
    };
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    internals.collectPasteSessionHashes = async (ctx) => {
      if (ctx.sessionManager.getSessionId() === "session-A") {
        started.resolve();
        await release.promise;
        return new Set([createHash("sha256").update("session-A").digest("hex")]);
      }
      return new Set([hashB]);
    };
    const startA = controller.onSessionStart(ctxA);
    await started.promise;
    await controller.onSessionStart(ctxB);
    expect(controller.getCounts()).toEqual({ total: 1, attached: 1, accessed: 0, cited: 0, discovered: 0 });
    release.resolve();
    await startA;
    branchB = branchB2;
    leafB = "p2";
    await controller.onSessionTree(ctxB);
    expect(controller.getCounts()).toEqual({ total: 1, attached: 1, accessed: 0, cited: 0, discovered: 0 });
  });
});
