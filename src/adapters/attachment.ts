import { createHash } from "node:crypto";

import { isPlainRecord } from "../core/guards.js";
import type { SourceKind } from "../core/types.js";

export const ATTACHMENT_CUSTOM_TYPE = "pi-prompt.attachments";
export const ATTACHMENT_ANONYMOUS_TITLE = "会话图片（匿名）";

export type MediaKind = Extract<SourceKind, "image" | "video">;
export type AttachmentMimeType = "image/png" | "image/jpeg" | "image/webp";
export type MediaMimeType = AttachmentMimeType | "image/gif";

export interface AttachmentVideoV1 {
  durationSeconds: number;
  frameCount: number;
}

export interface AttachmentItemV1 {
  imageIndex: number;
  kind: MediaKind;
  title: string;
  mimeType: AttachmentMimeType;
  imageSha256: string;
  width: number;
  height: number;
  video?: AttachmentVideoV1;
}

export interface MediaAttachmentEntryV1 {
  version: 1;
  userEntryId: string;
  attachments: AttachmentItemV1[];
}

export interface UserImageDescriptor {
  imageIndex: number;
  mimeType: MediaMimeType;
  imageSha256: string;
}

export interface UserImageParseResult {
  images: UserImageDescriptor[];
  rejected: number;
}

export interface AttachmentRecordInput {
  id: string;
  uri: string;
  kind: MediaKind;
  title: string;
  revision: string;
  mimeType: MediaMimeType;
  width?: number;
  height?: number;
  durationSeconds?: number;
  frameCount?: number;
  anonymous: boolean;
}

const MIME_TYPES: Readonly<Record<string, true>> = {
  "image/png": true,
  "image/jpeg": true,
  "image/webp": true,
};
const USER_IMAGE_MIME_TYPES: Readonly<Record<string, true>> = {
  ...MIME_TYPES,
  "image/gif": true,
};
const SAFE_USER_ENTRY_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const MAX_ENTRY_BYTES = 16 * 1024;
const MAX_ATTACHMENTS = 8;
const MAX_TITLE_BYTES = 256;
const MAX_EDGE = 8192;
const MAX_PIXELS = 16 * 1024 * 1024;
const MAX_IMAGE_BASE64_BYTES = 28 * 1024 * 1024;
const MAX_IMAGE_DECODED_BYTES = 20 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 2000;

function validMime(value: unknown): value is AttachmentMimeType {
  return typeof value === "string" && MIME_TYPES[value] === true;
}

function validUserImageMime(value: unknown): value is MediaMimeType {
  return typeof value === "string" && USER_IMAGE_MIME_TYPES[value] === true;
}

function validTitle(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  if (Buffer.byteLength(value, "utf8") > MAX_TITLE_BYTES) return false;
  if (CONTROL.test(value) || BIDI.test(value)) return false;
  return value.trim().length > 0;
}

function validDimension(width: unknown, height: unknown): boolean {
  if (typeof width !== "number" || typeof height !== "number") return false;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return false;
  if (width <= 0 || height <= 0 || width > MAX_EDGE || height > MAX_EDGE) return false;
  return width * height <= MAX_PIXELS;
}

function validVideo(value: unknown): value is AttachmentVideoV1 {
  if (!isPlainRecord(value)) return false;
  const duration = value.durationSeconds;
  const frames = value.frameCount;
  if (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0) return false;
  if (typeof frames !== "number" || !Number.isSafeInteger(frames) || frames < 1 || frames > 12) return false;
  return true;
}

/** 严格校验宿主 custom entry 的媒体协议；未知版本或任何畸形字段返回 undefined。 */
export function validateAttachmentEntry(value: unknown): MediaAttachmentEntryV1 | undefined {
  if (!isPlainRecord(value)) return undefined;
  if (value.version !== 1) return undefined;
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > MAX_ENTRY_BYTES) return undefined;
  if (typeof value.userEntryId !== "string" || !SAFE_USER_ENTRY_ID.test(value.userEntryId)) return undefined;
  if (!Array.isArray(value.attachments)) return undefined;
  if (value.attachments.length === 0 || value.attachments.length > MAX_ATTACHMENTS) return undefined;

  const indexes = new Set<number>();
  const attachments: AttachmentItemV1[] = [];
  for (const raw of value.attachments) {
    if (!isPlainRecord(raw)) return undefined;
    const imageIndex = raw.imageIndex;
    if (typeof imageIndex !== "number" || !Number.isSafeInteger(imageIndex) || imageIndex < 0) return undefined;
    if (indexes.has(imageIndex)) return undefined;
    indexes.add(imageIndex);
    const kind = raw.kind;
    if (kind !== "image" && kind !== "video") return undefined;
    if (!validTitle(raw.title)) return undefined;
    if (!validMime(raw.mimeType)) return undefined;
    if (typeof raw.imageSha256 !== "string" || !SHA256.test(raw.imageSha256)) return undefined;
    if (!validDimension(raw.width, raw.height)) return undefined;
    if (kind === "video") {
      if (!validVideo(raw.video)) return undefined;
    } else if (raw.video !== undefined) {
      return undefined;
    }
    attachments.push({
      imageIndex,
      kind,
      title: raw.title,
      mimeType: raw.mimeType,
      imageSha256: raw.imageSha256,
      width: raw.width as number,
      height: raw.height as number,
      ...(kind === "video" ? { video: { ...(raw.video as AttachmentVideoV1) } } : {}),
    });
  }
  return { version: 1, userEntryId: value.userEntryId, attachments };
}

export function attachmentUri(userEntryId: string, imageIndex: number): string {
  return `attachment://${encodeURIComponent(userEntryId)}/${imageIndex}`;
}

/** 媒体来源 ID 仅由 message/index 的稳定 URI 决定，不包含 kind/revision，匿名升级不换 ID。 */
export function mediaSourceId(uri: string): string {
  return createHash("sha256").update(uri).digest("hex");
}

/** 有界、按 entry ID 复用的图片摘要缓存；只保存摘要，不保存原始 Base64。 */
export class AttachmentMediaCache {
  private readonly entries = new Map<string, UserImageParseResult>();

  constructor(private readonly capacity = MAX_CACHE_ENTRIES) {}

  get(entryId: string): UserImageParseResult | undefined {
    const hit = this.entries.get(entryId);
    if (!hit) return undefined;
    this.entries.delete(entryId);
    this.entries.set(entryId, hit);
    return hit;
  }

  set(entryId: string, result: UserImageParseResult): void {
    this.entries.delete(entryId);
    this.entries.set(entryId, result);
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  clear(): void {
    this.entries.clear();
  }
}

function parseUserImagesUncached(content: unknown): UserImageParseResult {
  if (!Array.isArray(content)) return { images: [], rejected: 0 };
  const images: UserImageDescriptor[] = [];
  let rejected = 0;
  let imageIndex = 0;
  for (const block of content) {
    if (!isPlainRecord(block) || block.type !== "image") continue;
    const currentIndex = imageIndex;
    imageIndex += 1;
    if (!validUserImageMime(block.mimeType)) {
      rejected += 1;
      continue;
    }
    const data = block.data;
    if (typeof data !== "string" || data.length === 0 || data.length > MAX_IMAGE_BASE64_BYTES) {
      rejected += 1;
      continue;
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 !== 0) {
      rejected += 1;
      continue;
    }
    const bytes = Buffer.from(data, "base64");
    if (bytes.length === 0 || bytes.length > MAX_IMAGE_DECODED_BYTES) {
      rejected += 1;
      continue;
    }
    images.push({
      imageIndex: currentIndex,
      mimeType: block.mimeType,
      imageSha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  return { images, rejected };
}

/** 解析持久化 user message 中的图片块；每个图片块按出现顺序获得 imageIndex。 */
export function parseUserImages(
  entryId: string,
  content: unknown,
  cache?: AttachmentMediaCache,
): UserImageParseResult {
  const cached = cache?.get(entryId);
  if (cached) return cached;
  const parsed = parseUserImagesUncached(content);
  cache?.set(entryId, parsed);
  return parsed;
}

export function sameAttachmentMetadata(
  existing: {
    readonly kind: SourceKind;
    readonly revision?: string;
    readonly title?: string;
    readonly mimeType?: MediaMimeType;
    readonly width?: number;
    readonly height?: number;
    readonly durationSeconds?: number;
    readonly frameCount?: number;
    readonly anonymous?: boolean;
  },
  input: AttachmentRecordInput,
): boolean {
  return (
    existing.kind === input.kind &&
    existing.revision === input.revision &&
    existing.title === input.title &&
    existing.mimeType === input.mimeType &&
    existing.width === input.width &&
    existing.height === input.height &&
    existing.durationSeconds === input.durationSeconds &&
    existing.frameCount === input.frameCount &&
    (existing.anonymous ?? false) === input.anonymous
  );
}
