import {
  LIMITS,
  type EvidenceKind,
  type SourceEnvelopeV1,
  type SourceObservationV1,
  type SourceRecord,
  type SourcesState,
  sourceId,
} from "./types.js";

export interface ObservationContext {
  entryId: string;
  maxSources?: number;
}

function mergeLocators(existing: readonly string[], locator: string | undefined): readonly string[] {
  if (locator === undefined) return existing;
  if (existing.includes(locator)) return existing;
  if (existing.length >= LIMITS.locatorsPerSource) return existing;
  return [...existing, locator];
}

function mergeEvidence(existing: ReadonlySet<EvidenceKind>, next: EvidenceKind): ReadonlySet<EvidenceKind> {
  if (existing.has(next)) return existing;
  const merged = new Set(existing);
  merged.add(next);
  return merged;
}

/**
 * 确定性 reducer：来源按首次入表顺序稳定保留；满额后已有记录仍可更新。
 * 必须按 persisted entry 的祖先到后代顺序调用。
 */
export function applyObservation(
  state: SourcesState,
  observation: SourceObservationV1,
  context: ObservationContext,
): SourcesState {
  const revision = observation.revision === "" ? undefined : observation.revision;
  const id = sourceId(observation.kind, observation.uri, revision);
  const records = state.records as Map<string, SourceRecord>;
  const existing = records.get(id);
  if (existing) {
    records.set(id, {
      ...existing,
      evidence: mergeEvidence(existing.evidence, observation.evidence),
      locators: mergeLocators(existing.locators, observation.locator),
      observationCount: existing.observationCount + 1,
      lastEntryId: context.entryId,
      lastSequence: state.nextObservationSequence,
      ...(existing.title === undefined && observation.title !== undefined ? { title: observation.title } : {}),
      ...(existing.revision === undefined && revision !== undefined
        ? { revision }
        : {}),
    });
    state.nextObservationSequence += 1;
    return state;
  }
  const maxSources = context.maxSources ?? LIMITS.maxSources;
  if (records.size >= maxSources) {
    state.skippedObservations += 1;
    return state;
  }
  const record: SourceRecord = {
    id,
    kind: observation.kind,
    uri: observation.uri,
    evidence: new Set([observation.evidence]),
    firstEntryId: context.entryId,
    lastEntryId: context.entryId,
    locators: observation.locator === undefined ? [] : [observation.locator],
    observationCount: 1,
    lastSequence: state.nextObservationSequence,
    ...(observation.title === undefined ? {} : { title: observation.title }),
    ...(revision === undefined ? {} : { revision }),
  };
  state.nextObservationSequence += 1;
  records.set(id, record);
  return state;
}

export function applyEnvelope(
  state: SourcesState,
  envelope: SourceEnvelopeV1,
  context: ObservationContext,
): SourcesState {
  if (envelope.omitted !== undefined) state.omittedObservations += envelope.omitted;
  for (const observation of envelope.observations) {
    applyObservation(state, observation, context);
  }
  return state;
}

export interface MediaRecordInput {
  id: string;
  uri: string;
  kind: "image" | "video";
  title: string;
  revision: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  width?: number;
  height?: number;
  durationSeconds?: number;
  frameCount?: number;
  anonymous: boolean;
}

export interface PasteRecordInput {
  id: string;
  uri: string;
  title: string;
  sha256: string;
  bytes: number;
  lines: number;
}

/**
 * 本地粘贴文件来源与 document + file:// URI 主键统一。
 * 同 URI 哈希冲突拒绝新证据；重复同哈希 entry 幂等。
 */
export function applyPasteRecord(
  state: SourcesState,
  input: PasteRecordInput,
  context: ObservationContext,
): SourcesState {
  const records = state.records as Map<string, SourceRecord>;
  const existing = records.get(input.id);
  if (existing) {
    if (existing.kind !== "document" || existing.uri !== input.uri) {
      state.attachmentConflicts += 1;
      return state;
    }
    const metadata = existing.localAttachment;
    if (metadata) {
      if (metadata.sha256 !== input.sha256 || metadata.bytes !== input.bytes || metadata.lines !== input.lines) {
        state.attachmentConflicts += 1;
      }
      return state;
    }
    records.set(input.id, {
      ...existing,
      title: existing.title ?? input.title,
      evidence: mergeEvidence(existing.evidence, "attached"),
      lastEntryId: context.entryId,
      lastSequence: state.nextObservationSequence,
      observationCount: existing.observationCount + 1,
      localAttachment: { sha256: input.sha256, bytes: input.bytes, lines: input.lines },
    });
    state.nextObservationSequence += 1;
    return state;
  }
  const maxSources = context.maxSources ?? LIMITS.maxSources;
  if (records.size >= maxSources) {
    state.skippedObservations += 1;
    return state;
  }
  const record: SourceRecord = {
    id: input.id,
    kind: "document",
    uri: input.uri,
    title: input.title,
    evidence: new Set(["attached"]),
    firstEntryId: context.entryId,
    lastEntryId: context.entryId,
    locators: [],
    observationCount: 1,
    lastSequence: state.nextObservationSequence,
    localAttachment: { sha256: input.sha256, bytes: input.bytes, lines: input.lines },
  };
  state.nextObservationSequence += 1;
  records.set(input.id, record);
  return state;
}

/** 媒体记录按稳定 message/index ID 幂等更新；匿名 fallback 原位升级，不重复计数。 */
export function applyAttachmentRecord(
  state: SourcesState,
  input: MediaRecordInput,
  context: ObservationContext,
): SourcesState {
  const records = state.records as Map<string, SourceRecord>;
  const existing = records.get(input.id);
  if (existing) {
    if (existing.uri !== input.uri) {
      state.attachmentConflicts += 1;
      return state;
    }
    if (existing.anonymous === true && input.anonymous) return state;
    if (existing.anonymous === true) {
      if (existing.revision !== input.revision) {
        state.attachmentConflicts += 1;
        return state;
      }
      records.set(input.id, {
        ...existing,
        kind: input.kind,
        title: input.title,
        revision: input.revision,
        mimeType: input.mimeType,
        lastEntryId: context.entryId,
        anonymous: false,
        ...(input.width === undefined ? {} : { width: input.width }),
        ...(input.height === undefined ? {} : { height: input.height }),
        ...(input.durationSeconds === undefined ? {} : { durationSeconds: input.durationSeconds }),
        ...(input.frameCount === undefined ? {} : { frameCount: input.frameCount }),
      });
      return state;
    }
    if (input.anonymous) return state;
    if (
      existing.kind === input.kind &&
      existing.revision === input.revision &&
      existing.title === input.title &&
      existing.mimeType === input.mimeType &&
      existing.width === input.width &&
      existing.height === input.height &&
      existing.durationSeconds === input.durationSeconds &&
      existing.frameCount === input.frameCount
    ) {
      return state;
    }
    state.attachmentConflicts += 1;
    return state;
  }

  const maxSources = context.maxSources ?? LIMITS.maxSources;
  if (records.size >= maxSources) {
    state.skippedObservations += 1;
    return state;
  }
  const record: SourceRecord = {
    id: input.id,
    kind: input.kind,
    uri: input.uri,
    title: input.title,
    revision: input.revision,
    evidence: new Set(["attached"]),
    firstEntryId: context.entryId,
    lastEntryId: context.entryId,
    locators: [],
    observationCount: 1,
    lastSequence: state.nextObservationSequence,
    mimeType: input.mimeType,
    anonymous: input.anonymous,
    ...(input.width === undefined ? {} : { width: input.width }),
    ...(input.height === undefined ? {} : { height: input.height }),
    ...(input.durationSeconds === undefined ? {} : { durationSeconds: input.durationSeconds }),
    ...(input.frameCount === undefined ? {} : { frameCount: input.frameCount }),
  };
  state.nextObservationSequence += 1;
  records.set(input.id, record);
  return state;
}

/** recent-first，稳定 tie-break id。 */
export function sortedRecords(state: SourcesState): readonly SourceRecord[] {
  return [...state.records.values()].sort((left, right) => {
    const leftSequence = left.lastSequence ?? 0;
    const rightSequence = right.lastSequence ?? 0;
    if (leftSequence !== rightSequence) return rightSequence - leftSequence;
    return left.id.localeCompare(right.id);
  });
}
