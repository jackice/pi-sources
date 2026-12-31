import { AttachmentMediaCache } from "../adapters/attachment.js";
import { documentObservation } from "../adapters/document.js";
import { extractSurfObservation, parseSurfCommand } from "../adapters/surf.js";
import { isPlainRecord } from "../core/guards.js";
import { normalizeHttpUri } from "../core/normalize.js";
import { isSuccessfulReadResult, readResultHasContent } from "../core/read-result.js";
import { countSources, markProjectedTip, projectBranch, type ProjectionEntry, type ProjectionResult, type SourceCounts } from "../core/projection.js";
import { applyObservation } from "../core/registry.js";
import type { AssistantLinkOptions } from "../adapters/assistant.js";
import type { SourceObservationV1 as Observation } from "../core/types.js";
import {
  LIMITS,
  SOURCE_NAMESPACE,
  type SourcesState,
  type SourceObservationV1,
  buildEnvelope,
  emptySourcesState,
} from "../core/types.js";
import {
  confirmPasteReadBinding,
  confirmReadBinding,
  createPasteReadBinding,
  createReadBinding,
  type PasteReadBinding,
  type ReadBinding,
} from "./read-binding.js";
import { createHash } from "node:crypto";
import { constants, realpathSync } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { SourceRecord } from "../core/types.js";
import type { SourcesConfig } from "./config.js";
import type { HudRenderModel } from "../ui/hud-layout.js";

export interface SessionManagerLike {
  getEntries(): readonly ProjectionEntry[];
  getBranch(): readonly ProjectionEntry[];
  getLeafId(): string | null;
  getSessionId(): string;
  getEntry?(id: string): ProjectionEntry | undefined;
  getHeader?(): unknown;
}

interface SessionHeaderLike {
  readonly id?: string;
  readonly parentSession?: string;
}

interface ReadOperationToken {
  readonly generation: number;
  readonly epoch: number;
  readonly sessionId: string;
  readonly owner: SessionManagerLike | undefined;
}

function sessionHeader(value: unknown): SessionHeaderLike {
  if (!isPlainRecord(value)) return {};
  return {
    ...(typeof value.id === "string" ? { id: value.id } : {}),
    ...(typeof value.parentSession === "string" ? { parentSession: value.parentSession } : {}),
  };
}

async function readSessionHeader(path: string): Promise<SessionHeaderLike | undefined> {
  let handle;
  try {
    handle = await open(
      path,
      constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0),
    );
    const stat = await handle.stat();
    if (!stat.isFile()) return undefined;
    const buffer = Buffer.allocUnsafe(64 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead === 0) return undefined;
    const raw = buffer.subarray(0, bytesRead);
    const end = raw.indexOf(10);
    const line = (end >= 0 ? raw.subarray(0, end) : raw).toString("utf8");
    const parsed: unknown = JSON.parse(line);
    if (!isPlainRecord(parsed) || parsed.type !== "session") return undefined;
    return sessionHeader(parsed);
  } catch {
    return undefined;
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }
}

function sessionIdFromPath(path: string): string | undefined {
  const file = basename(path);
  if (!file.endsWith(".jsonl")) return undefined;
  const stem = file.slice(0, -6);
  const index = stem.indexOf("_");
  const candidate = index >= 0 ? stem.slice(index + 1) : undefined;
  return candidate && /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(candidate) ? candidate : undefined;
}

export interface UiLike {
  notify(message: string, level: "info" | "warning" | "error"): void;
}

export interface HudPort {
  update(model: HudRenderModel): void;
  clear(): void;
}

export interface SessionContextLike {
  cwd: string;
  mode: "tui" | "rpc" | "json" | "print";
  sessionManager: SessionManagerLike;
  ui: UiLike;
}

export interface ToolCallLike {
  toolName: string;
  toolCallId: string;
  input: unknown;
}

export interface ToolResultLike extends ToolCallLike {
  content: unknown;
  details: unknown;
  isError: boolean;
}

export interface TurnEndLike {
  outcome?: string;
  messageEntryId: string;
  toolResultEntryIds: readonly string[];
  message?: { role?: unknown; content?: unknown };
  toolResults: readonly { toolCallId: string }[];
}

export interface Diagnostics {
  invalidDetails: number;
  duplicateNamespace: number;
  adapterErrors: number;
}

export interface HudModel {
  counts: SourceCounts;
  text?: string;
}

export const HUD_KEY = SOURCE_NAMESPACE;

export function formatHud(counts: SourceCounts): string {
  if (counts.attached > 0) {
    return `Sources (${counts.total}) · ${counts.attached} attached · ${counts.accessed} accessed · ${counts.cited} linked`;
  }
  return `Sources (${counts.total}) · ${counts.accessed} accessed · ${counts.cited} linked`;
}

export class SourcesController {
  readonly config: SourcesConfig;
  private generation = 0;
  private readEpoch = 0;
  private initialized = false;
  private readyPromise: Promise<void> = Promise.resolve();
  private resolveReady: (() => void) | undefined;
  private workspaceRoots: readonly string[] = [];
  private state: SourcesState = emptySourcesState();
  private leafId: string | null = null;
  private sessionId = "";
  private lastProjectedEntryId: string | undefined;
  private pendingReads = new Map<string, ReadBinding | PasteReadBinding>();
  private readonly agentDir: string;
  private readonly pasteRoot: string;
  private pasteSessionHashes = new Set<string>();
  private pendingObservations = new Map<string, SourceObservationV1[]>();
  private readonly mediaCache = new AttachmentMediaCache();
  private queuedRefresh: Promise<void> | undefined;
  private assistantLinks:
    | ((content: unknown, options: AssistantLinkOptions) => Observation[])
    | undefined;
  private hud: HudPort | undefined;
  private ownerManager: SessionManagerLike | undefined;
  private hudVisible = false;
  private notifiedConfigError = false;
  readonly diagnostics: Diagnostics = { invalidDetails: 0, duplicateNamespace: 0, adapterErrors: 0 };

  constructor(config: SourcesConfig, options: { agentDir?: string } = {}) {
    this.config = config;
    const agentDir = options.agentDir ?? process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
    this.agentDir = resolve(agentDir);
    this.pasteRoot = join(this.agentDir, "attachments", "pastes");
  }

  getGeneration(): number {
    return this.generation;
  }

  isReady(): boolean {
    return this.initialized;
  }

  getState(): SourcesState {
    return this.state;
  }

  getCounts(): SourceCounts {
    return countSources(this.state);
  }

  getSessionId(): string {
    return this.sessionId;
  }

  attachHud(port: HudPort | undefined): void {
    this.hud = port;
  }

  /** 只解除自己仍持有的 port；已被新挂载替换时不做任何事。 */
  detachHud(port: HudPort | undefined): void {
    if (this.hud === port) this.hud = undefined;
  }

  /** 事件 ctx 必须来自当前挂载的 SessionManager；旧 runner 的迟到事件直接丢弃。 */
  private accepts(ctx: SessionContextLike): boolean {
    return this.ownerManager !== undefined && ctx.sessionManager === this.ownerManager;
  }

  private captureReadToken(): ReadOperationToken {
    return {
      generation: this.generation,
      epoch: this.readEpoch,
      sessionId: this.sessionId,
      owner: this.ownerManager,
    };
  }

  private async waitUntilReady(token: ReadOperationToken, ctx?: SessionContextLike): Promise<boolean> {
    if (!this.initialized) await this.readyPromise;
    return this.initialized && this.isReadTokenCurrent(token, ctx);
  }

  private isReadTokenCurrent(token: ReadOperationToken, ctx?: SessionContextLike): boolean {
    return (
      this.generation === token.generation &&
      this.readEpoch === token.epoch &&
      this.sessionId === token.sessionId &&
      this.ownerManager === token.owner &&
      (ctx === undefined || this.accepts(ctx))
    );
  }

  private leafReachable(manager: SessionManagerLike, originLeafId: string | null | undefined): boolean {
    if (originLeafId === undefined) return true;
    const currentLeaf = manager.getLeafId();
    if (currentLeaf === originLeafId) return true;
    if (originLeafId === null || currentLeaf === null) return false;
    const getEntry = manager.getEntry;
    if (getEntry) {
      const seen = new Set<string>();
      let cursor: string | null = currentLeaf;
      while (cursor && !seen.has(cursor)) {
        if (cursor === originLeafId) return true;
        seen.add(cursor);
        cursor = getEntry.call(manager, cursor)?.parentId ?? null;
      }
      return false;
    }
    return manager.getBranch().some((entry) => entry.id === originLeafId);
  }

  /** getEntry 覆盖整个会话树；turn_end 的条目还必须在当前 leaf 的祖先链上。 */
  private onCurrentBranch(ctx: SessionContextLike, id: string): boolean {
    const getEntry = ctx.sessionManager.getEntry;
    if (!getEntry) return true;
    const seen = new Set<string>();
    let cursor = ctx.sessionManager.getLeafId();
    while (cursor && !seen.has(cursor)) {
      if (cursor === id) return true;
      seen.add(cursor);
      cursor = getEntry.call(ctx.sessionManager, cursor)?.parentId ?? null;
    }
    return false;
  }

  getHudModel(): HudModel {
    const counts = this.getCounts();
    if (!this.config.hud || counts.total === 0) return { counts };
    if (!this.config.includeDiscovered && counts.accessed === 0 && counts.cited === 0 && counts.attached === 0) {
      return { counts };
    }
    return { counts, text: formatHud(counts) };
  }

  noteConfigError(ctx: SessionContextLike, message: string): void {
    if (this.notifiedConfigError) return;
    this.notifiedConfigError = true;
    if (ctx.mode === "tui") ctx.ui.notify(message, "warning");
  }

  private async loadAssistantLinks(): Promise<(content: unknown, options: AssistantLinkOptions) => Observation[]> {
    if (!this.assistantLinks) {
      const module = await import("../adapters/assistant.js");
      this.assistantLinks = module.extractAssistantLinks;
    }
    return this.assistantLinks;
  }

  private hasAssistantText(entries: readonly ProjectionEntry[]): boolean {
    return entries.some((entry) => {
      if (entry.type !== "message" || !isPlainRecord(entry.message)) return false;
      return entry.message.role === "assistant";
    });
  }

  async onSessionStart(ctx: SessionContextLike): Promise<void> {
    this.resolveReady?.();
    this.readyPromise = Promise.resolve();
    this.resolveReady = undefined;
    const ready = Promise.withResolvers<void>();
    const resolveReady = ready.resolve;
    this.readyPromise = ready.promise;
    this.resolveReady = resolveReady;
    this.generation += 1;
    this.readEpoch += 1;
    const generation = this.generation;
    const manager = ctx.sessionManager;
    const sessionId = manager.getSessionId();
    const lexicalWorkspaceRoot = resolve(ctx.cwd);
    let workspaceRoots: readonly string[] = [lexicalWorkspaceRoot];
    try {
      const realWorkspaceRoot = realpathSync.native(lexicalWorkspaceRoot);
      if (realWorkspaceRoot !== lexicalWorkspaceRoot) workspaceRoots = [lexicalWorkspaceRoot, realWorkspaceRoot];
    } catch {
      // 工作区不可达时保留词法根，供确定性投影分类使用。
    }
    this.initialized = false;
    this.ownerManager = manager;
    this.state = emptySourcesState();
    this.pendingReads.clear();
    this.pendingObservations.clear();
    this.mediaCache.clear();
    this.queuedRefresh = undefined;
    this.lastProjectedEntryId = undefined;
    this.leafId = null;
    this.pasteSessionHashes = new Set();
    this.sessionId = sessionId;
    this.workspaceRoots = workspaceRoots;
    try {
      const hashes = await this.collectPasteSessionHashes(ctx, sessionId);
      if (this.generation !== generation || this.ownerManager !== manager || this.sessionId !== sessionId) return;
      this.pasteSessionHashes = hashes;
      this.initialized = true;
      await this.refresh(ctx);
    } finally {
      resolveReady();
      if (this.resolveReady === resolveReady) this.resolveReady = undefined;
    }
  }

  private async collectPasteSessionHashes(ctx: SessionContextLike, sessionId: string): Promise<Set<string>> {
    const hashes = new Set<string>();
    const add = (id: unknown): void => {
      if (typeof id === "string" && id.length > 0 && id.length <= 512) {
        hashes.add(createHash("sha256").update(id).digest("hex"));
      }
    };
    add(sessionId);
    const manager = ctx.sessionManager;
    if (typeof manager.getHeader !== "function") return hashes;
    let parent = sessionHeader(manager.getHeader()).parentSession;
    const visited = new Set<string>();
    for (let depth = 0; typeof parent === "string" && parent.length > 0 && depth < 32 && !visited.has(parent); depth += 1) {
      visited.add(parent);
      const header = await readSessionHeader(parent);
      if (header?.id) {
        add(header.id);
        parent = header.parentSession;
      } else {
        add(sessionIdFromPath(parent));
        break;
      }
    }
    return hashes;
  }

  async onSessionTree(ctx: SessionContextLike): Promise<void> {
    if (!this.accepts(ctx)) return;
    this.readEpoch += 1;
    this.pendingReads.clear();
    this.pendingObservations.clear();
    await this.refresh(ctx);
  }

  onSessionShutdown(): void {
    this.generation += 1;
    this.readEpoch += 1;
    this.initialized = false;
    this.resolveReady?.();
    this.resolveReady = undefined;
    this.readyPromise = Promise.resolve();
    this.workspaceRoots = [];
    this.ownerManager = undefined;
    this.pendingReads.clear();
    this.pendingObservations.clear();
    this.mediaCache.clear();
    this.queuedRefresh = undefined;
    this.state = emptySourcesState();
    this.lastProjectedEntryId = undefined;
    this.leafId = null;
    this.clearHud();
  }

  private scheduleRefresh(ctx: SessionContextLike): void {
    if (this.queuedRefresh) return;
    const generation = this.generation;
    this.queuedRefresh = Promise.resolve()
      .then(async () => {
        this.queuedRefresh = undefined;
        if (generation !== this.generation) return;
        try {
          await this.refresh(ctx);
        } catch {
          if (generation === this.generation) this.diagnostics.adapterErrors += 1;
        }
      });
  }

  async refresh(ctx: SessionContextLike): Promise<ProjectionResult> {
    if (!this.accepts(ctx) || !this.initialized) {
      return { state: this.state, leafId: this.leafId, mode: "unchanged", projectedEntryIds: [] };
    }
    const generation = this.generation;
    const sessionId = this.sessionId;
    const baseState = this.state;
    const baseLeaf = this.leafId;
    const baseCursor = this.lastProjectedEntryId;
    const branch = ctx.sessionManager.getBranch();
    const leafId = ctx.sessionManager.getLeafId();
    const assistantLinks = this.hasAssistantText(branch) ? await this.loadAssistantLinks() : undefined;
    const staleBeforeProjection =
      generation !== this.generation ||
      this.ownerManager !== ctx.sessionManager ||
      this.sessionId !== sessionId ||
      ctx.sessionManager.getLeafId() !== leafId ||
      this.state !== baseState ||
      this.leafId !== baseLeaf ||
      this.lastProjectedEntryId !== baseCursor;
    if (staleBeforeProjection) {
      this.scheduleRefresh(ctx);
      return { state: this.state, leafId: this.leafId, mode: "unchanged", projectedEntryIds: [] };
    }
    const result = projectBranch(branch, baseState, {
      leafId,
      ...(baseCursor === undefined ? {} : { lastProjectedEntryId: baseCursor }),
      maxSources: this.config.maxSources,
      allowPrivateHosts: this.config.allowPrivateHosts,
      mediaCache: this.mediaCache,
      ...(assistantLinks ? { assistantLinks } : {}),
      isDenied: uri => this.isDenied(uri),
      pasteRoot: this.pasteRoot,
      pasteSessionHashes: this.pasteSessionHashes,
      ...(this.workspaceRoots.length === 0 ? {} : { workspaceRoots: this.workspaceRoots }),
    });
    if (result.mode !== "unchanged" || result.leafId !== this.leafId) {
      const stale =
        generation !== this.generation ||
        this.ownerManager !== ctx.sessionManager ||
        this.sessionId !== sessionId ||
        ctx.sessionManager.getLeafId() !== leafId ||
        this.state !== baseState ||
        this.leafId !== baseLeaf ||
        this.lastProjectedEntryId !== baseCursor;
      if (stale) {
        this.scheduleRefresh(ctx);
        return { state: this.state, leafId: this.leafId, mode: "unchanged", projectedEntryIds: [] };
      }
      this.state = result.state;
      this.leafId = result.leafId;
      this.lastProjectedEntryId = result.leafId ?? undefined;
      this.updateHud();
    }
    return result;
  }

  onToolCall(event: ToolCallLike, ctx: SessionContextLike): void {
    if (!this.accepts(ctx) || !this.initialized || event.toolName !== "read") return;
    this.pendingReads.delete(event.toolCallId);
    if (!this.config.enabled || !this.config.adapters.document) return;
    const input = isPlainRecord(event.input) ? event.input : {};
    const result = createReadBinding(input.path, ctx.cwd);
    if (result.ok && !this.isPasteRootPath(result.binding.absolutePath)) this.pendingReads.set(event.toolCallId, result.binding);
  }

  /** 工具调用前补齐当前分支投影，再尝试受控会话粘贴附件读取通道。 */
  async onToolCallAsync(event: ToolCallLike, ctx: SessionContextLike): Promise<void> {
    if (!this.accepts(ctx) || event.toolName !== "read") return;
    const token = this.captureReadToken();
    if (!(await this.waitUntilReady(token, ctx))) return;
    const callLeaf = ctx.sessionManager.getLeafId();
    const current = (): boolean => this.isReadTokenCurrent(token, ctx) && ctx.sessionManager.getLeafId() === callLeaf;
    this.pendingReads.delete(event.toolCallId);
    if (!this.config.enabled || !this.config.adapters.document) return;
    const input = isPlainRecord(event.input) ? event.input : {};
    const workspace = createReadBinding(input.path, ctx.cwd);
    if (workspace.ok && !this.isPasteRootPath(workspace.binding.absolutePath)) {
      if (current()) this.pendingReads.set(event.toolCallId, workspace.binding);
      return;
    }
    await this.refresh(ctx);
    if (!current() || !this.config.enabled || !this.config.adapters.document) return;
    const bindingOptions = {
      agentDir: this.agentDir,
      state: this.state,
      sessionId: this.sessionId,
      leafId: ctx.sessionManager.getLeafId(),
    };
    if (workspace.ok) {
      const candidates = new Set<string>([
        workspace.binding.absolutePath,
        ...this.matchingPasteRecordPaths(workspace.binding.absolutePath),
      ]);
      if (typeof input.path === "string") candidates.add(input.path);
      for (const candidate of candidates) {
        if (!current()) return;
        const paste = await createPasteReadBinding(candidate, { ...bindingOptions, state: this.state });
        if (!current()) return;
        if (paste.ok) {
          this.pendingReads.set(event.toolCallId, paste.binding);
          return;
        }
        if (paste.reason !== "not_attached" && paste.reason !== "invalid_path" && paste.reason !== "outside_root") {
          return;
        }
      }
      // pasteRoot 内的文件只能走受控附件通道，任何失败都不得回退普通工作区 document 绑定。
      return;
    }
    const paste = await createPasteReadBinding(input.path, { ...bindingOptions, state: this.state });
    if (current() && paste.ok) this.pendingReads.set(event.toolCallId, paste.binding);
  }

  private isPasteRootPath(path: string): boolean {
    const inside = (root: string, target = path): boolean => {
      const rel = relative(root, target);
      return rel.length > 0 && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
    };
    const canonical = (target: string): string => {
      try {
        return realpathSync.native(target);
      } catch {
        return target;
      }
    };
    if (inside(this.pasteRoot, path)) return true;
    const realPath = canonical(path);
    return inside(this.pasteRoot, realPath) || inside(canonical(this.pasteRoot), realPath);
  }

  private matchingPasteRecordPaths(realPath: string): string[] {
    const paths: string[] = [];
    for (const record of this.state.records.values()) {
      if (!record.localAttachment || record.uri.slice(0, 5).toLowerCase() !== "file:") continue;
      try {
        const candidate = fileURLToPath(record.uri);
        if (realpathSync.native(candidate) === realPath) paths.push(candidate);
      } catch {
        // 记录路径当前不可达时由 paste binding 报告 missing/changed。
      }
    }
    return paths;
  }

  onToolResult(event: ToolResultLike, ctx?: SessionContextLike): { details: unknown } | undefined {
    if (ctx && !this.accepts(ctx)) return undefined;
    let observations: SourceObservationV1[] = [];
    try {
      observations = this.observationsFor(event);
    } catch {
      this.diagnostics.adapterErrors += 1;
      return undefined;
    } finally {
      this.pendingReads.delete(event.toolCallId);
    }
    return this.mergeObservations(event, observations);
  }

  /** 粘贴附件读取需在工具成功后异步复核 inode/size/mtime/hash，确认后才写 accessed。 */
  async onToolResultAsync(event: ToolResultLike, ctx?: SessionContextLike): Promise<{ details: unknown } | undefined> {
    if (ctx && !this.accepts(ctx)) return undefined;
    const token = this.captureReadToken();
    if (!(await this.waitUntilReady(token, ctx))) return undefined;
    const binding = this.pendingReads.get(event.toolCallId);
    if (!binding || !("channel" in binding) || binding.channel !== "paste") {
      return this.onToolResult(event, ctx);
    }
    this.pendingReads.delete(event.toolCallId);
    if (!this.config.enabled || !this.config.adapters.document || !isSuccessfulReadResult(event)) return undefined;
    if (!this.ownerManager || !this.isReadTokenCurrent(token, ctx)) return undefined;
    const confirmed = await confirmPasteReadBinding(binding);
    if (!confirmed || !this.isReadTokenCurrent(token, ctx)) return undefined;
    if (!(await this.pasteBindingCurrent(binding, ctx, token))) return undefined;
    if (!this.isReadTokenCurrent(token, ctx)) return undefined;
    return this.mergeObservations(event, [documentObservation(binding)]);
  }

  private async pasteBindingCurrent(
    binding: PasteReadBinding,
    ctx: SessionContextLike | undefined,
    token: ReadOperationToken,
  ): Promise<boolean> {
    if (!this.ownerManager || !this.isReadTokenCurrent(token, ctx)) return false;
    if (ctx) {
      if (!this.accepts(ctx)) return false;
      const refreshed = await this.refresh(ctx);
      if (!this.isReadTokenCurrent(token, ctx)) return false;
      const currentLeaf = ctx.sessionManager.getLeafId();
      if (refreshed.leafId !== currentLeaf || this.leafId !== currentLeaf) return false;
      if (ctx.sessionManager.getSessionId() !== this.sessionId) return false;
    }
    const manager = ctx?.sessionManager ?? this.ownerManager;
    if (!this.leafReachable(manager, binding.leafId)) return false;
    if (binding.sessionId !== undefined && binding.sessionId !== this.sessionId) return false;
    const uri = pathToFileURL(binding.absolutePath).href;
    for (const record of this.state.records.values()) {
      if (
        record.kind === "document" &&
        record.uri === uri &&
        record.localAttachment?.sha256 === binding.sha256 &&
        record.evidence.has("attached")
      ) {
        return true;
      }
    }
    return false;
  }

  private mergeObservations(
    event: ToolResultLike,
    observations: SourceObservationV1[],
  ): { details: unknown } | undefined {
    if (observations.length === 0) return undefined;
    const { envelope } = buildEnvelope(observations);
    if (envelope.observations.length === 0) return undefined;
    const existing = event.details;
    let merged: { details: unknown } | undefined;
    if (existing === undefined) {
      merged = { details: { [SOURCE_NAMESPACE]: envelope } };
    } else if (!isPlainRecord(existing)) {
      this.diagnostics.invalidDetails += 1;
    } else if (SOURCE_NAMESPACE in existing) {
      this.diagnostics.duplicateNamespace += 1;
    } else {
      merged = { details: { ...existing, [SOURCE_NAMESPACE]: envelope } };
    }
    if (!merged) return undefined;
    this.pendingObservations.set(event.toolCallId, envelope.observations);
    return merged;
  }

  async localAttachmentOpenTarget(
    record: SourceRecord,
  ): Promise<{ ok: true; uri: string } | { ok: false; reason: string }> {
    if (!record.localAttachment || record.uri.slice(0, 5).toLowerCase() !== "file:") return { ok: false, reason: "not_local_attachment" };
    let path: string;
    try {
      path = fileURLToPath(record.uri);
    } catch {
      return { ok: false, reason: "invalid_uri" };
    }
    const binding = await createPasteReadBinding(path, { agentDir: this.agentDir, state: this.state });
    if (binding.ok) return { ok: true, uri: pathToFileURL(binding.binding.absolutePath).href };
    if (binding.reason === "missing") return { ok: false, reason: "File missing" };
    if (binding.reason === "changed") return { ok: false, reason: "File changed" };
    return { ok: false, reason: "File unavailable" };
  }

  /**
   * 正常追加只处理本 turn 的已提交条目，避免每轮扫描整条分支。
   * 分支跳转、fork、压缩与恢复仍走 refresh 的完整重建。
   */
  async onTurnEnd(event: TurnEndLike, ctx: SessionContextLike): Promise<void> {
    if (!this.accepts(ctx) || !this.initialized) return;
    if (!this.onCurrentBranch(ctx, event.messageEntryId)) return;
    if (ctx.sessionManager.getBranch().some((entry) => entry.id === event.messageEntryId)) {
      await this.refresh(ctx);
      this.pendingObservations.clear();
      return;
    }
    const generation = this.generation;
    try {
      // Pi 只在能解析出持久化 ID 时加入 toolResultEntryIds；长度不一致时不能按索引归属。
      if (event.toolResultEntryIds.length !== event.toolResults.length) {
        this.pendingObservations.clear();
        await this.refresh(ctx);
        return;
      }
      const covered = [...this.pendingObservations.keys()].every((id) =>
        event.toolResults.some((result) => result.toolCallId === id),
      );
      if (!covered) {
        this.pendingObservations.clear();
        await this.refresh(ctx);
        return;
      }
      const pending = new Map(this.pendingObservations);
      for (let index = 0; index < event.toolResults.length; index += 1) {
        const toolResult = event.toolResults[index];
        const entryId = event.toolResultEntryIds[index];
        if (!toolResult || entryId === undefined) continue;
        const observations = pending.get(toolResult.toolCallId);
        if (!observations) continue;
        pending.delete(toolResult.toolCallId);
        for (const observation of observations) {
          applyObservation(this.state, observation, {
            entryId,
            maxSources: this.config.maxSources,
          });
        }
      }
      if (pending.size > 0) {
        this.pendingObservations.clear();
        await this.refresh(ctx);
        return;
      }
      if (event.message?.role === "assistant" && event.outcome === "completed") {
        const extract = await this.loadAssistantLinks();
        if (generation !== this.generation) return;
        for (const observation of extract(event.message.content, {
          maxLinks: LIMITS.linksPerMessage,
          allowPrivateHosts: this.config.allowPrivateHosts,
        })) {
          if (this.isDenied(observation.uri)) continue;
          applyObservation(this.state, observation, {
            entryId: event.messageEntryId,
            maxSources: this.config.maxSources,
          });
        }
      }
      this.pendingObservations.clear();
      this.leafId = ctx.sessionManager.getLeafId();
      this.lastProjectedEntryId = this.leafId ?? event.messageEntryId;
      markProjectedTip(this.state, this.lastProjectedEntryId);
      this.updateHud();
    } catch {
      if (generation !== this.generation) return;
      this.diagnostics.adapterErrors += 1;
      this.pendingObservations.clear();
      await this.refresh(ctx);
    }
  }

  private observationsFor(event: ToolResultLike): SourceObservationV1[] {
    if (!this.config.enabled || event.isError) return [];
    if (event.toolName === "read" && !readResultHasContent(event)) return [];
    const input = isPlainRecord(event.input) ? event.input : {};
    if (event.toolName === "read" && this.config.adapters.document) {
      const binding = this.pendingReads.get(event.toolCallId);
      if (binding && !("channel" in binding) && confirmReadBinding(binding)) {
        return [documentObservation(binding)];
      }
      return [];
    }
    if (event.toolName === "bash" && this.config.adapters.surf) {
      const command = parseSurfCommand(input.command);
      if (!command) return [];
      const observation = extractSurfObservation(command, event.content);
      if (!observation) return [];
      const normalized = this.normalizeWebObservation(observation);
      return normalized ? [normalized] : [];
    }
    return [];
  }

  private normalizeWebObservation(observation: SourceObservationV1): SourceObservationV1 | undefined {
    if (observation.kind !== "web" && observation.kind !== "github") return observation;
    const normalized = normalizeHttpUri(observation.uri, { allowPrivateHosts: this.config.allowPrivateHosts });
    if (!normalized.ok) return undefined;
    if (this.isDenied(normalized.uri)) return undefined;
    return {
      ...observation,
      kind: normalized.kind,
      uri: normalized.uri,
      ...(normalized.locator === undefined ? {} : { locator: normalized.locator }),
    };
  }

  private isDenied(uri: string): boolean {
    if (this.config.denyHosts.length === 0) return false;
    try {
      const host = new URL(uri).hostname.toLowerCase().replace(/\.$/, "");
      return this.config.denyHosts.some((denied) => {
        const normalized = denied.toLowerCase();
        return host === normalized || host.endsWith(`.${normalized}`);
      });
    } catch {
      return true;
    }
  }

  private updateHud(): void {
    const model = this.getHudModel();
    if (model.text === undefined) {
      this.clearHud();
      return;
    }
    this.hud?.update({
      total: model.counts.total,
      ...(model.counts.attached > 0 ? { attached: model.counts.attached } : {}),
      accessed: model.counts.accessed,
      cited: model.counts.cited,
      icons: this.config.hudIcons,
    });
    this.hudVisible = true;
  }

  private clearHud(): void {
    if (!this.hudVisible) return;
    this.hud?.clear();
    this.hudVisible = false;
  }
}
