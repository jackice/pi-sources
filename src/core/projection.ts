import { SOURCE_NAMESPACE, type SourcesState, emptySourcesState, validateEnvelope } from "./types.js";
import { applyEnvelope } from "./registry.js";
import { isPlainRecord } from "./guards.js";

/** 投影所需的最小 session entry 形状；Pi 的 SessionEntry 结构兼容。 */
export interface ProjectionEntry {
  type: string;
  id: string;
  parentId: string | null;
  message?: unknown;
}

export interface ProjectionOptions {
  leafId: string | null;
  lastProjectedEntryId?: string;
  maxSources?: number;
  allowPrivateHosts?: boolean;
}

export interface ProjectionResult {
  state: SourcesState;
  leafId: string | null;
  mode: "incremental" | "rebuild" | "unchanged";
  projectedEntryIds: readonly string[];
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

function applyMessageEntry(
  state: SourcesState,
  entry: ProjectionEntry,
  options: ProjectionOptions,
): void {
  if (!isPlainRecord(entry.message)) return;
  const message = entry.message;
  const role = message.role;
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
    applyEnvelope(state, validated.envelope, {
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
      state: emptySourcesState(),
      leafId: options.leafId,
      mode: "rebuild",
      projectedEntryIds: [],
    };
  }

  if (previous && options.lastProjectedEntryId !== undefined) {
    const lastIndex = chain.findIndex((entry) => entry.id === options.lastProjectedEntryId);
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
      for (const entry of pending) {
        if (entry.type === "message") applyMessageEntry(previous, entry, options);
      }
      return {
        state: previous,
        leafId: options.leafId,
        mode: "incremental",
        projectedEntryIds: pending.map((entry) => entry.id),
      };
    }
  }

  const state = emptySourcesState();
  for (const entry of chain) {
    if (entry.type === "message") applyMessageEntry(state, entry, options);
  }
  return {
    state,
    leafId: options.leafId,
    mode: "rebuild",
    projectedEntryIds: chain.map((entry) => entry.id),
  };
}

export interface SourceCounts {
  total: number;
  accessed: number;
  cited: number;
  discovered: number;
}

export function countSources(state: SourcesState): SourceCounts {
  let accessed = 0;
  let cited = 0;
  let discovered = 0;
  for (const record of state.records.values()) {
    if (record.evidence.has("accessed")) accessed += 1;
    if (record.evidence.has("cited")) cited += 1;
    if (record.evidence.has("discovered")) discovered += 1;
  }
  return { total: state.records.size, accessed, cited, discovered };
}
