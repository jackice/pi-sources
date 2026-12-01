import { describe, expect, it } from "vitest";

import { normalizeHttpUri, sanitizeLocator, sanitizeTitle, truncateUtf8 } from "../../src/core/normalize.js";
import { sourceId } from "../../src/core/types.js";

describe("URL 归一化", () => {
  it("A01: host 大小写、默认端口与 utm 归一为同一 ID", () => {
    const a = normalizeHttpUri("HTTP://Example.COM:80/Path/?utm_source=x&utm_medium=y&q=1");
    const b = normalizeHttpUri("http://example.com/Path/?q=1");
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.uri).toBe("http://example.com/Path/?q=1");
    expect(b.uri).toBe(a.uri);
    expect(sourceId("web", a.uri)).toBe(sourceId("web", b.uri));
  });

  it("A02: path、query 顺序与普通锚点保持不同身份", () => {
    const variants = [
      "https://example.com/a",
      "https://example.com/A",
      "https://example.com/a?x=1&y=2",
      "https://example.com/a?y=2&x=1",
      "https://example.com/a/",
    ];
    const uris = variants.map((variant) => {
      const result = normalizeHttpUri(variant);
      expect(result.ok).toBe(true);
      return result.ok ? result.uri : "";
    });
    expect(new Set(uris).size).toBe(uris.length);
  });

  it("普通锚点分离为 locator，SPA hash 保留在 URI", () => {
    const doc = normalizeHttpUri("https://example.com/page#section-2");
    expect(doc).toEqual({ ok: true, uri: "https://example.com/page", kind: "web", locator: "section-2" });
    const spa = normalizeHttpUri("https://example.com/app#/route/1");
    expect(spa.ok).toBe(true);
    if (spa.ok) expect(spa.uri).toBe("https://example.com/app#/route/1");
  });

  it("A03: userinfo、危险 scheme、敏感 query、私网全部拒绝", () => {
    expect(normalizeHttpUri("https://user:pass@example.com/").ok).toBe(false);
    expect(normalizeHttpUri("file:///etc/passwd").ok).toBe(false);
    expect(normalizeHttpUri("javascript:alert(1)").ok).toBe(false);
    expect(normalizeHttpUri("https://example.com/?access_token=abc").ok).toBe(false);
    expect(normalizeHttpUri("https://example.com/?API_KEY=abc").ok).toBe(false);
    expect(normalizeHttpUri("https://example.com/#password=x").ok).toBe(false);
    expect(normalizeHttpUri("http://127.0.0.1/").ok).toBe(false);
    expect(normalizeHttpUri("http://10.1.2.3/").ok).toBe(false);
    expect(normalizeHttpUri("http://localhost/").ok).toBe(false);
    expect(normalizeHttpUri("http://[fe80::1]/").ok).toBe(false);
    expect(normalizeHttpUri("http://[fd00::1]/").ok).toBe(false);
    expect(normalizeHttpUri("http://100.64.0.1/").ok).toBe(false);
    expect(normalizeHttpUri("http://127.0.0.1/", { allowPrivateHosts: true }).ok).toBe(true);
  });

  it("A04: 标题清洗 ANSI/OSC/bidi，并按字节截断", () => {
    const dirty = "\u001b[31mred\u001b[0m\u001b]0;title\u0007 \u202Eevil\u202C 中文";
    const clean = sanitizeTitle(dirty);
    expect(clean).toBe("red evil 中文");
    expect(clean).not.toContain("\u001b");
    expect(clean).not.toContain("\u202E");
    const long = "中".repeat(200);
    const truncated = sanitizeTitle(long);
    expect(truncated).toBeDefined();
    if (truncated) {
      expect(Buffer.byteLength(truncated, "utf8")).toBeLessThanOrEqual(256);
      expect(truncated.endsWith("中")).toBe(true);
    }
    expect(sanitizeLocator(" line:1-2\n")).toBe("line:1-2");
    const locator = sanitizeLocator("中".repeat(200));
    expect(locator).toBeDefined();
    if (locator) expect(Buffer.byteLength(locator, "utf8")).toBeLessThanOrEqual(128);
    expect(truncateUtf8("abc", 2)).toBe("ab");
  });

  it("GitHub 分类只匹配精确 host", () => {
    const github = normalizeHttpUri("https://github.com/openai/codex");
    const evil = normalizeHttpUri("https://github.com.evil.com/openai/codex");
    expect(github.ok && github.kind).toBe("github");
    expect(evil.ok && evil.kind).toBe("web");
  });
});
