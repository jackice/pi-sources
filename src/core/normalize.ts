import { LIMITS, type SourceKind } from "./types.js";

export type NormalizeFailure =
  | "invalid_url"
  | "unsupported_scheme"
  | "userinfo"
  | "empty_host"
  | "sensitive_query"
  | "sensitive_fragment"
  | "private_host"
  | "too_long";

export type NormalizeResult =
  | { ok: true; uri: string; kind: SourceKind; locator?: string }
  | { ok: false; reason: NormalizeFailure };

const TRACKING_KEYS: Readonly<Record<string, true>> = {
  gclid: true,
  fbclid: true,
  msclkid: true,
  dclid: true,
  yclid: true,
};

const SENSITIVE_KEYS: Readonly<Record<string, true>> = {
  token: true,
  access_token: true,
  refresh_token: true,
  id_token: true,
  api_key: true,
  apikey: true,
  signature: true,
  sig: true,
  password: true,
  passwd: true,
  session: true,
  sessionid: true,
  session_id: true,
  sid: true,
  auth: true,
  authorization: true,
  credential: true,
  credentials: true,
  secret: true,
  client_secret: true,
};

const GITHUB_HOSTS: Readonly<Record<string, true>> = {
  "github.com": true,
  "www.github.com": true,
  "api.github.com": true,
  "gist.github.com": true,
  "raw.githubusercontent.com": true,
};

/** 按 UTF-8 字节截断，且不切断多字节字符。 */
export function truncateUtf8(text: string, maxBytes: number): string {
  const buffer = Buffer.from(text, "utf8");
  if (buffer.byteLength <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && ((buffer[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return buffer.subarray(0, end).toString("utf8");
}

/**
 * 清洗不可信文本：去 CSI/OSC/DCS 终端序列、C0/C1 控制字符与 bidi 覆盖。
 * 与 pi-ui sanitizeText 的行为保持一致，但核心层不加载 UI 包，避免拖慢宿主启动。
 */
export function sanitizeText(text: string): string {
  return text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, "")
    .replace(/\x1bP[\s\S]*?(?:\x1b\\|\x07|$)/g, "")
    .replace(/\x90[\s\S]*?(?:\x9c|\x07|$)/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "")
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g, "");
}

/** 清洗不可信标题：去终端序列/控制字符/bidi，限制字节数。 */
export function sanitizeTitle(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const cleaned = sanitizeText(value).replace(/\s+/g, " ").trim();
  if (cleaned.length === 0) return undefined;
  return truncateUtf8(cleaned, LIMITS.titleBytes);
}

/** 清洗 locator：用于展示的行号/锚点，不参与主身份。 */
export function sanitizeLocator(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const cleaned = sanitizeText(value).replace(/[\s\u0000-\u001f]+/g, "");
  if (cleaned.length === 0) return undefined;
  return truncateUtf8(cleaned, LIMITS.locatorBytes);
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1" || host === "::") return true;
  if (host.startsWith("::ffff:")) {
    const mapped = host.slice("::ffff:".length);
    if (/^[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(mapped)) {
      const [high = "0", low = "0"] = mapped.split(":");
      const value = (Number.parseInt(high, 16) * 0x10000 + Number.parseInt(low, 16)) >>> 0;
      return isPrivateHost(`${value >>> 24}.${(value >>> 16) & 0xff}.${(value >>> 8) & 0xff}.${value & 0xff}`);
    }
    return isPrivateHost(mapped);
  }
  if (host.includes(":") && (host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd"))) return true;
  if (host === "0.0.0.0") return true;
  if (host.startsWith("127.")) return true;
  if (host.startsWith("10.")) return true;
  if (host.startsWith("192.168.")) return true;
  if (host.startsWith("169.254.")) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  return false;
}

function hasSensitiveKey(text: string): boolean {
  for (const part of text.split(/[&?;]/)) {
    const key = part.split("=")[0] ?? "";
    if (SENSITIVE_KEYS[key.toLowerCase()] === true) return true;
  }
  return false;
}

export interface NormalizeOptions {
  /** 仅测试环境显式开启；生产默认拒绝回环/私网。 */
  allowPrivateHosts?: boolean;
}

/**
 * 规范化 http(s) URL。保留 path 大小写、尾斜杠、query 语义与顺序；
 * 普通锚点分离为 locator，SPA hash 路由保留在 URI 内。
 */
export function normalizeHttpUri(raw: string, options: NormalizeOptions = {}): NormalizeResult {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: "unsupported_scheme" };
  }
  if (url.username.length > 0 || url.password.length > 0) {
    return { ok: false, reason: "userinfo" };
  }
  if (url.hostname.length === 0) return { ok: false, reason: "empty_host" };
  if (!options.allowPrivateHosts && isPrivateHost(url.hostname)) {
    return { ok: false, reason: "private_host" };
  }

  const kept: string[] = [];
  for (const [key, value] of url.searchParams) {
    const normalizedKey = key.toLowerCase();
    if (TRACKING_KEYS[normalizedKey] === true || normalizedKey.startsWith("utm_")) continue;
    if (SENSITIVE_KEYS[normalizedKey] === true) return { ok: false, reason: "sensitive_query" };
    kept.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
  }

  const fragment = url.hash.startsWith("#") ? url.hash.slice(1) : url.hash;
  let locator: string | undefined;
  let keepHash = false;
  if (fragment.length > 0) {
    if (hasSensitiveKey(fragment)) return { ok: false, reason: "sensitive_fragment" };
    if (fragment.startsWith("/") || fragment.startsWith("!")) keepHash = true;
    else locator = sanitizeLocator(fragment);
  }

  const base = `${url.protocol}//${url.host}${url.pathname}`;
  const canonical = `${base}${kept.length > 0 ? `?${kept.join("&")}` : ""}${keepHash ? `#${fragment}` : ""}`;
  if (Buffer.byteLength(canonical, "utf8") > LIMITS.uriBytes) {
    return { ok: false, reason: "too_long" };
  }
  return {
    ok: true,
    uri: canonical,
    kind: GITHUB_HOSTS[url.hostname.toLowerCase()] === true ? "github" : "web",
    ...(locator === undefined ? {} : { locator }),
  };
}

/** 仅允许 http(s) 且与给定 host 完全一致的分类入口。 */
export function classifyUri(uri: string): SourceKind {
  try {
    const url = new URL(uri);
    if (url.protocol === "file:") return "document";
    if (GITHUB_HOSTS[url.hostname.toLowerCase()] === true) return "github";
    return "web";
  } catch {
    return "web";
  }
}
