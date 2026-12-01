import { createHash } from "node:crypto";

import { isPlainRecord } from "./guards.js";

export const SOURCE_NAMESPACE = "pi-sources";

export const LIMITS = {
  observationsPerTool: 32,
  linksPerMessage: 64,
  structuredBytes: 256 * 1024,
  structuredDepth: 12,
  structuredNodes: 4096,
  uriBytes: 2048,
  titleBytes: 256,
  locatorBytes: 128,
  envelopeBytes: 16 * 1024,
  maxSources: 2000,
  locatorsPerSource: 16,
} as const;

export type SourceKind = "web" | "github" | "document" | "mcp" | "memory";
export type EvidenceKind = "discovered" | "accessed" | "cited";

export interface SourceObservationV1 {
  kind: SourceKind;
  uri: string;
  title?: string;
  evidence: EvidenceKind;
  revision?: string;
  locator?: string;
  adapter: string;
}

export interface SourceEnvelopeV1 {
  version: 1;
  observations: SourceObservationV1[];
  omitted?: number;
}

export interface SourceRecord {
  id: string;
  kind: SourceKind;
  uri: string;
  title?: string;
  revision?: string;
  evidence: ReadonlySet<EvidenceKind>;
  firstEntryId: string;
  lastEntryId: string;
  locators: readonly string[];
  observationCount: number;
}

export interface SourcesState {
  records: ReadonlyMap<string, SourceRecord>;
  /** 因分支来源数达到上限而跳过处理的 observation 数。 */
  skippedObservations: number;
  /** envelope 自己报告因配额未纳入的条数。 */
  omittedObservations: number;
  /** 校验失败、安全拒绝或无法归属的 observation 数。 */
  rejectedObservations: number;
  unknownEnvelopeVersions: number;
  truncatedInputs: number;
}

export function emptySourcesState(): SourcesState {
  return {
    records: new Map(),
    skippedObservations: 0,
    omittedObservations: 0,
    rejectedObservations: 0,
    unknownEnvelopeVersions: 0,
    truncatedInputs: 0,
  };
}

const KINDS: Readonly<Record<string, true>> = {
  web: true,
  github: true,
  document: true,
  mcp: true,
  memory: true,
};
const EVIDENCES: Readonly<Record<string, true>> = {
  discovered: true,
  accessed: true,
  cited: true,
};

export interface ValidationResult {
  envelope: SourceEnvelopeV1;
  rejected: number;
  truncated: boolean;
}

function utf8Length(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

function optionalString(value: unknown, limit: number): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== "string") return null;
  if (utf8Length(value) > limit) return null;
  return value;
}

/**
 * 运行时校验持久化或工具产生的 envelope；未知版本返回 undefined，由调用方计数并跳过。
 * 超过每工具条数时截断而不是整体失败，截断数量计入 omitted。
 */
export function validateEnvelope(value: unknown): ValidationResult | undefined {
  if (!isPlainRecord(value)) return undefined;
  if (value.version !== 1) return undefined;
  if (!Array.isArray(value.observations)) return undefined;

  const observations: SourceObservationV1[] = [];
  let rejected = 0;
  const raw = value.observations;
  const limit = Math.min(raw.length, LIMITS.observationsPerTool);
  for (let index = 0; index < limit; index += 1) {
    const entry = raw[index];
    if (!isPlainRecord(entry)) {
      rejected += 1;
      continue;
    }
    const kind = entry.kind;
    const uri = entry.uri;
    const evidence = entry.evidence;
    const adapter = entry.adapter;
    if (typeof kind !== "string" || KINDS[kind] !== true) {
      rejected += 1;
      continue;
    }
    if (typeof uri !== "string" || uri.length === 0 || utf8Length(uri) > LIMITS.uriBytes) {
      rejected += 1;
      continue;
    }
    if (typeof evidence !== "string" || EVIDENCES[evidence] !== true) {
      rejected += 1;
      continue;
    }
    if (typeof adapter !== "string" || adapter.length === 0 || adapter.length > 64) {
      rejected += 1;
      continue;
    }
    const title = optionalString(entry.title, LIMITS.titleBytes);
    const revision = optionalString(entry.revision, LIMITS.locatorBytes);
    const locator = optionalString(entry.locator, LIMITS.locatorBytes);
    if (title === null || revision === null || locator === null) {
      rejected += 1;
      continue;
    }
    observations.push({
      kind: kind as SourceKind,
      uri,
      evidence: evidence as EvidenceKind,
      adapter,
      ...(title === undefined ? {} : { title }),
      ...(revision === undefined ? {} : { revision }),
      ...(locator === undefined ? {} : { locator }),
    });
  }

  const omittedRaw = typeof value.omitted === "number" && Number.isSafeInteger(value.omitted) && value.omitted > 0 ? value.omitted : 0;
  const truncated = raw.length > limit;
  const omitted = Math.min(Number.MAX_SAFE_INTEGER, omittedRaw + (raw.length - limit));
  return {
    envelope: {
      version: 1,
      observations,
      ...(omitted > 0 ? { omitted } : {}),
    },
    rejected,
    truncated,
  };
}

export interface EnvelopeBuildResult {
  envelope: SourceEnvelopeV1;
  omitted: number;
}

/** 构建 envelope：按每工具上限截断，并保证 UTF-8 序列化不超过预算。 */
export function buildEnvelope(observations: readonly SourceObservationV1[]): EnvelopeBuildResult {
  let accepted = observations.slice(0, LIMITS.observationsPerTool);
  let omitted = observations.length - accepted.length;
  let envelope: SourceEnvelopeV1 = {
    version: 1,
    observations: accepted,
    ...(omitted > 0 ? { omitted } : {}),
  };
  while (accepted.length > 0 && Buffer.byteLength(JSON.stringify(envelope), "utf8") > LIMITS.envelopeBytes) {
    accepted = accepted.slice(0, -1);
    omitted += 1;
    envelope = {
      version: 1,
      observations: accepted,
      ...(omitted > 0 ? { omitted } : {}),
    };
  }
  return { envelope, omitted };
}

export function sourceId(kind: SourceKind, canonicalUri: string, revision?: string): string {
  return createHash("sha256").update(JSON.stringify([kind, canonicalUri, revision ?? ""])).digest("hex");
}

export function isSourceKind(value: unknown): value is SourceKind {
  return typeof value === "string" && KINDS[value] === true;
}

export function isEvidenceKind(value: unknown): value is EvidenceKind {
  return typeof value === "string" && EVIDENCES[value] === true;
}
