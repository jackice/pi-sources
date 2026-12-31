import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ATTACHMENT_ANONYMOUS_TITLE,
  ATTACHMENT_CUSTOM_TYPE,
  AttachmentMediaCache,
  attachmentUri,
  mediaSourceId,
  parseUserImages,
  validateAttachmentEntry,
} from "../adapters/attachment.js";
import {
  PASTE_CUSTOM_TYPE,
  controlledPasteSessionHash,
  isControlledPastePath,
  isPasteStorePath,
  messageTextBlocks,
  pasteStoreSessionHash,
  validatePasteAttachmentEntry,
} from "../adapters/paste.js";
import { LIMITS, SOURCE_NAMESPACE, type SourceObservationV1, type SourcesState, cloneSourcesState, emptySourcesState, sourceId, validateEnvelope } from "./types.js";
import { applyAttachmentRecord, applyEnvelope, applyObservation, applyPasteRecord } from "./registry.js";
import { isPlainRecord } from "./guards.js";
import { isSuccessfulReadResult } from "./read-result.js";

/** 投影所需的最小 session entry 形状；Pi 的 SessionEntry 结构兼容。 */
export interface ProjectionEntry {
  type: string;
  id: string;
  parentId: string | null;
  message?: unknown;
  customType?: unknown;
  data?: unknown;
}

export interface ProjectionOptions {
  leafId: string | null;
  lastProjectedEntryId?: string;
  maxSources?: number;
  allowPrivateHosts?: boolean;
  mediaCache?: AttachmentMediaCache;
  assistantLinks?: (content: unknown, options: { maxLinks?: number; allowPrivateHosts?: boolean }) => SourceObservationV1[];
  isDenied?: (uri: string) => boolean;
  pasteRoot?: string;
  pasteSessionHashes?: ReadonlySet<string>;
  workspaceRoots?: readonly string[];
}

export interface ProjectionResult {
  state: SourcesState;
  leafId: string | null;
  mode: "incremental" | "rebuild" | "unchanged";
  projectedEntryIds: readonly string[];
}

const PROJECTED_TIP = Symbol("pi-sources.projectedTip");
interface ProjectedState extends SourcesState {
  readonly [PROJECTED_TIP]?: string | null;
}

export function markProjectedTip(state: SourcesState, tip: string | null): void {
  Object.defineProperty(state, PROJECTED_TIP, {
    value: tip,
    enumerable: false,
    configurable: true,
    writable: true,
  });
}

function projectedTip(state: SourcesState): string | null | undefined {
  return (state as ProjectedState)[PROJECTED_TIP];
}

function withProjectedTip(state: SourcesState, tip: string | null): SourcesState {
  markProjectedTip(state, tip);
  return state;
}

function branchChain(entries: readonly ProjectionEntry[], leafId: string | null): ProjectionEntry[] | undefined {
  if (leafId === null) return [];
  const byId = new Map<string, ProjectionEntry>();
  for (const entry of entries) byId.set(entry.id, entry);
  const chain: ProjectionEntry[] = [];
  const visited = new Set<string>();
  let cursor: string | null = leafId;
  while (cursor !== null) {
    if (visited.has(cursor)) return undefined;
    visited.add(cursor);
    const entry = byId.get(cursor);
    if (!entry) return undefined;
    chain.push(entry);
    cursor = entry.parentId;
  }
  return chain.reverse();
}

function applyUserMessage(state: SourcesState, entry: ProjectionEntry, options: ProjectionOptions): void {
  if (!isPlainRecord(entry.message) || entry.message.role !== "user") return;
  const parsed = parseUserImages(entry.id, entry.message.content, options.mediaCache);
  state.rejectedObservations += parsed.rejected;
  for (const image of parsed.images) {
    const uri = attachmentUri(entry.id, image.imageIndex);
    applyAttachmentRecord(
      state,
      {
        id: mediaSourceId(uri),
        uri,
        kind: "image",
        title: ATTACHMENT_ANONYMOUS_TITLE,
        revision: image.imageSha256,
        mimeType: image.mimeType,
        anonymous: true,
      },
      {
        entryId: entry.id,
        ...(options.maxSources === undefined ? {} : { maxSources: options.maxSources }),
      },
    );
  }
}

function applyAttachmentEntry(
  state: SourcesState,
  entry: ProjectionEntry,
  chain: readonly ProjectionEntry[],
  index: number,
  options: ProjectionOptions,
): void {
  if (entry.type !== "custom" || entry.customType !== ATTACHMENT_CUSTOM_TYPE) return;
  const metadata = validateAttachmentEntry(entry.data);
  if (!metadata) {
    state.rejectedObservations += 1;
    return;
  }
  let userEntry: ProjectionEntry | undefined;
  for (let position = 0; position < index; position += 1) {
    const candidate = chain[position];
    if (!candidate || candidate.id !== metadata.userEntryId) continue;
    if (candidate.type === "message" && isPlainRecord(candidate.message) && candidate.message.role === "user") {
      userEntry = candidate;
    }
    break;
  }
  if (!userEntry || !isPlainRecord(userEntry.message)) {
    state.rejectedObservations += metadata.attachments.length;
    return;
  }
  const actualImages = parseUserImages(userEntry.id, userEntry.message.content, options.mediaCache).images;
  const matched: Array<{ item: (typeof metadata.attachments)[number] }> = [];
  for (const item of metadata.attachments) {
    const actual = actualImages.find((image) => image.imageIndex === item.imageIndex);
    if (!actual || actual.mimeType !== item.mimeType || actual.imageSha256 !== item.imageSha256) {
      state.rejectedObservations += 1;
      continue;
    }
    matched.push({ item });
  }
  if (matched.length !== metadata.attachments.length) return;
  for (const { item } of matched) {
    const uri = attachmentUri(userEntry.id, item.imageIndex);
    applyAttachmentRecord(
      state,
      {
        id: mediaSourceId(uri),
        uri,
        kind: item.kind,
        title: item.title,
        revision: item.imageSha256,
        mimeType: item.mimeType,
        width: item.width,
        height: item.height,
        ...(item.video === undefined
          ? {}
          : { durationSeconds: item.video.durationSeconds, frameCount: item.video.frameCount }),
        anonymous: false,
      },
      {
        entryId: entry.id,
        ...(options.maxSources === undefined ? {} : { maxSources: options.maxSources }),
      },
    );
  }
}

function applyPasteEntry(
  state: SourcesState,
  entry: ProjectionEntry,
  chain: readonly ProjectionEntry[],
  index: number,
  options: ProjectionOptions,
): void {
  if (entry.type !== "custom" || entry.customType !== PASTE_CUSTOM_TYPE) return;
  const metadata = validatePasteAttachmentEntry(entry.data);
  if (!metadata) {
    state.rejectedObservations += 1;
    return;
  }
  let userEntry: ProjectionEntry | undefined;
  for (let position = 0; position < index; position += 1) {
    const candidate = chain[position];
    if (!candidate || candidate.id !== metadata.userEntryId) continue;
    if (candidate.type === "message" && isPlainRecord(candidate.message) && candidate.message.role === "user") {
      userEntry = candidate;
    }
    break;
  }
  if (!userEntry || !isPlainRecord(userEntry.message)) {
    state.rejectedObservations += metadata.files.length;
    return;
  }
  const blocks = messageTextBlocks(userEntry.message.content);
  if (blocks === undefined) {
    state.rejectedObservations += metadata.files.length;
    return;
  }
  for (const file of metadata.files) {
    if (options.pasteRoot !== undefined) {
      if (!isControlledPastePath(file.path, options.pasteRoot, file.id)) {
        state.rejectedObservations += metadata.files.length;
        return;
      }
      const sessionHash = controlledPasteSessionHash(file.path, options.pasteRoot);
      if (sessionHash === undefined || options.pasteSessionHashes?.has(sessionHash) !== true) {
        state.rejectedObservations += metadata.files.length;
        return;
      }
    }
    if (!blocks.some((block) => block.includes(file.reference))) {
      state.rejectedObservations += metadata.files.length;
      return;
    }
  }
  for (const file of metadata.files) {
    const uri = pathToFileURL(file.path).href;
    applyPasteRecord(
      state,
      {
        id: sourceId("document", uri, undefined),
        uri,
        title: file.title,
        sha256: file.sha256,
        bytes: file.bytes,
        lines: file.lines,
      },
      {
        entryId: entry.id,
        ...(options.maxSources === undefined ? {} : { maxSources: options.maxSources }),
      },
    );
  }
}

function isInsidePath(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel.length > 0 && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function isControlledPasteUri(
  uri: string,
  pasteRoot: string,
  workspaceRoots?: readonly string[],
  pasteSessionHashes?: ReadonlySet<string>,
): boolean {
  if (uri.slice(0, 5).toLowerCase() !== "file:") return false;
  try {
    const path = fileURLToPath(uri);
    if (isInsidePath(pasteRoot, path)) return true;
    if (!isPasteStorePath(path)) return false;
    const sessionHash = pasteStoreSessionHash(path);
    if (sessionHash !== undefined && pasteSessionHashes?.has(sessionHash) === true) return true;
    // 明确属于已冻结工作区根的普通文件不按附件存储形状误判。
    if (workspaceRoots?.some((root) => isInsidePath(root, path))) return false;
    return true;
  } catch {
    return false;
  }
}

function applyEntry(
  state: SourcesState,
  entry: ProjectionEntry,
  chain: readonly ProjectionEntry[],
  index: number,
  options: ProjectionOptions,
): void {
  if (entry.type === "custom") {
    if (entry.customType === PASTE_CUSTOM_TYPE) applyPasteEntry(state, entry, chain, index, options);
    else applyAttachmentEntry(state, entry, chain, index, options);
    return;
  }
  if (entry.type !== "message") return;
  if (isPlainRecord(entry.message) && entry.message.role === "user") {
    applyUserMessage(state, entry, options);
    return;
  }
  applyMessageEntry(state, entry, options);
}

function applyMessageEntry(
  state: SourcesState,
  entry: ProjectionEntry,
  options: ProjectionOptions,
): void {
  if (!isPlainRecord(entry.message)) return;
  const message = entry.message;
  const role = message.role;
  if (role === "assistant") {
    if (!options.assistantLinks || message.stopReason === "aborted" || message.stopReason === "error") return;
    const observations = options.assistantLinks(message.content, {
      maxLinks: LIMITS.linksPerMessage,
      ...(options.allowPrivateHosts === undefined ? {} : { allowPrivateHosts: options.allowPrivateHosts }),
    });
    for (const observation of observations) {
      if (options.isDenied?.(observation.uri)) continue;
      applyObservation(state, observation, {
        entryId: entry.id,
        ...(options.maxSources === undefined ? {} : { maxSources: options.maxSources }),
      });
    }
    return;
  }
  if (role === "toolResult") {
    const details = message.details;
    if (!isPlainRecord(details)) return;
    const raw = details[SOURCE_NAMESPACE];
    if (raw === undefined) return;
    const validated = validateEnvelope(raw);
    if (!validated) {
      state.unknownEnvelopeVersions += 1;
      return;
    }
    state.rejectedObservations += validated.rejected;
    if (validated.truncated) state.truncatedInputs += 1;
    let observations = validated.envelope.observations;
    if (options.pasteRoot !== undefined) {
      const successfulRead = isSuccessfulReadResult(message);
      observations = observations.filter((observation) => {
        if (!isControlledPasteUri(
          observation.uri,
          options.pasteRoot!,
          options.workspaceRoots,
          options.pasteSessionHashes,
        )) return true;
        if (
          observation.kind !== "document" ||
          observation.adapter !== "document" ||
          observation.evidence !== "accessed" ||
          !successfulRead
        ) {
          state.rejectedObservations += 1;
          return false;
        }
        const existing = state.records.get(sourceId(observation.kind, observation.uri, observation.revision));
        if (existing?.localAttachment !== undefined && existing.evidence.has("attached")) return true;
        state.rejectedObservations += 1;
        return false;
      });
    }
    applyEnvelope(state, { ...validated.envelope, observations }, {
      entryId: entry.id,
      ...(options.maxSources === undefined ? {} : { maxSources: options.maxSources }),
    });
    return;
  }
}

/**
 * 从当前分支重建或增量投影来源。lastProjectedEntryId 不在祖先链上、
 * leaf 缺失或链路损坏时退回完整重建。
 */
export function projectBranch(
  entries: readonly ProjectionEntry[],
  previous: SourcesState | undefined,
  options: ProjectionOptions,
): ProjectionResult {
  const chain = branchChain(entries, options.leafId);
  if (chain === undefined) {
    return {
      state: withProjectedTip(emptySourcesState(), options.leafId),
      leafId: options.leafId,
      mode: "rebuild",
      projectedEntryIds: [],
    };
  }

  if (previous && options.lastProjectedEntryId !== undefined) {
    const previousTip = projectedTip(previous);
    const lastIndex = previousTip === options.lastProjectedEntryId
      ? chain.findIndex((entry) => entry.id === options.lastProjectedEntryId)
      : -1;
    if (lastIndex >= 0) {
      const pending = chain.slice(lastIndex + 1);
      if (pending.length === 0) {
        return {
          state: previous,
          leafId: options.leafId,
          mode: "unchanged",
          projectedEntryIds: [],
        };
      }
      const nextState = cloneSourcesState(previous);
      for (let index = lastIndex + 1; index < chain.length; index += 1) {
        const entry = chain[index];
        if (entry) applyEntry(nextState, entry, chain, index, options);
      }
      return {
        state: withProjectedTip(nextState, options.leafId),
        leafId: options.leafId,
        mode: "incremental",
        projectedEntryIds: pending.map((entry) => entry.id),
      };
    }
  }

  const state = emptySourcesState();
  for (let index = 0; index < chain.length; index += 1) {
    const entry = chain[index];
    if (entry) applyEntry(state, entry, chain, index, options);
  }
  return {
    state: withProjectedTip(state, options.leafId),
    leafId: options.leafId,
    mode: "rebuild",
    projectedEntryIds: chain.map((entry) => entry.id),
  };
}

export interface SourceCounts {
  total: number;
  attached: number;
  accessed: number;
  cited: number;
  discovered: number;
}

export function countSources(state: SourcesState): SourceCounts {
  let attached = 0;
  let accessed = 0;
  let cited = 0;
  let discovered = 0;
  for (const record of state.records.values()) {
    if (record.evidence.has("attached")) attached += 1;
    if (record.evidence.has("accessed")) accessed += 1;
    if (record.evidence.has("cited")) cited += 1;
    if (record.evidence.has("discovered")) discovered += 1;
  }
  return { total: state.records.size, attached, accessed, cited, discovered };
}
