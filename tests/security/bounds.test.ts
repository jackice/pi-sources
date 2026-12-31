import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { confirmReadBinding, createReadBinding } from "../../src/pi/read-binding.js";
import { buildEnvelope, emptySourcesState, validateEnvelope } from "../../src/core/types.js";
import { applyEnvelope } from "../../src/core/registry.js";

const tempRoots: string[] = [];

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-sources-test-"));
  tempRoots.push(root);
  return root;
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("A05: 有界 envelope 校验", () => {
  it("未知版本、错误结构与非对象 observation 被拒绝", () => {
    expect(validateEnvelope({ version: 2, observations: [] })).toBeUndefined();
    expect(validateEnvelope("nope")).toBeUndefined();
    const result = validateEnvelope({
      version: 1,
      observations: [
        { kind: "web", uri: "https://example.com", evidence: "accessed", adapter: "x" },
        { kind: "nope", uri: "https://example.com", evidence: "accessed", adapter: "x" },
        { kind: "web", uri: 42, evidence: "accessed", adapter: "x" },
        { kind: "web", uri: "https://example.com", evidence: "maybe", adapter: "x" },
        null,
      ],
    });
    expect(result?.envelope.observations).toHaveLength(1);
    expect(result?.rejected).toBe(4);
  });

  it("超过每工具上限时截断并计入 omitted", () => {
    const observations = Array.from({ length: 100 }, (_, index) => ({
      kind: "web",
      uri: `https://example.com/${index}`,
      evidence: "accessed",
      adapter: "x",
    }));
    const result = validateEnvelope({ version: 1, observations, omitted: 3 });
    expect(result?.envelope.observations).toHaveLength(32);
    expect(result?.envelope.omitted).toBe(71);
    expect(result?.truncated).toBe(true);
  });

  it("构建 envelope 不超过字节预算", () => {
    const observations = Array.from({ length: 32 }, (_, index) => ({
      kind: "web" as const,
      uri: `https://example.com/${index}/${"a".repeat(1800)}`,
      evidence: "accessed" as const,
      adapter: "x",
    }));
    const { envelope } = buildEnvelope(observations);
    expect(Buffer.byteLength(JSON.stringify(envelope), "utf8")).toBeLessThanOrEqual(16 * 1024);
  });

  it("R07: 受控文档 file URI 允许编码膨胀，普通 URI 仍保持 2048 与 16 KiB 预算", () => {
    const longPath = `/tmp/${"中文目录/".repeat(60)}agent/attachments/pastes/${"a".repeat(64)}/11111111-1111-4111-8111-111111111111.md`;
    const fileUri = pathToFileURL(longPath).href;
    expect(Buffer.byteLength(longPath, "utf8")).toBeLessThanOrEqual(2048);
    expect(Buffer.byteLength(fileUri, "utf8")).toBeGreaterThan(2048);
    const observation = { kind: "document" as const, uri: fileUri, evidence: "accessed" as const, adapter: "document" };
    const built = buildEnvelope([observation]);
    expect(built.envelope.observations).toHaveLength(1);
    expect(built.omitted).toBe(0);
    expect(Buffer.byteLength(JSON.stringify(built.envelope), "utf8")).toBeLessThanOrEqual(16 * 1024);
    expect(validateEnvelope(built.envelope)?.envelope.observations).toHaveLength(1);

    const web = { kind: "web" as const, uri: `https://example.com/${"a".repeat(3000)}`, evidence: "accessed" as const, adapter: "x" };
    expect(buildEnvelope([web]).envelope.observations).toHaveLength(0);
    expect(validateEnvelope({ version: 1, observations: [web] })?.rejected).toBe(1);

    const overPath = `/tmp/${"a".repeat(2100)}.md`;
    const overPathUri = pathToFileURL(overPath).href;
    expect(Buffer.byteLength(overPathUri, "utf8")).toBeLessThanOrEqual(8 * 1024);
    const overDocument = { kind: "document" as const, uri: overPathUri, evidence: "accessed" as const, adapter: "document" };
    expect(buildEnvelope([overDocument]).envelope.observations).toHaveLength(0);
    expect(validateEnvelope({ version: 1, observations: [overDocument] })?.rejected).toBe(1);

    const longFiles = Array.from({ length: 10 }, (_, index) => ({
      kind: "document" as const,
      uri: pathToFileURL(`${longPath.slice(0, -3)}${index}.md`).href,
      evidence: "accessed" as const,
      adapter: "document",
    }));
    const bounded = buildEnvelope(longFiles);
    expect(Buffer.byteLength(JSON.stringify(bounded.envelope), "utf8")).toBeLessThanOrEqual(16 * 1024);
    expect(bounded.omitted).toBeGreaterThan(0);
  });

  it("超过 16 KiB 的持久化 envelope 整体拒绝，不截成假地址", () => {
    const observations = Array.from({ length: 32 }, (_, index) => ({
      kind: "web",
      uri: `https://example.com/${"a".repeat(2000)}/${index}`,
      evidence: "accessed",
      adapter: "x",
      title: "t".repeat(256),
      locator: "l".repeat(128),
    }));
    const oversized = { version: 1, observations: observations.map((item) => ({ ...item })) };
    const envelope = validateEnvelope(oversized);
    expect(envelope).toBeUndefined();
  });

  it("巨大数组与深层对象被有界处理", () => {
    const state = emptySourcesState();
    const huge = Array.from({ length: 500 }, (_, index) => ({
      kind: "web",
      uri: `https://example.com/${index}`,
      evidence: "discovered",
      adapter: "x",
    }));
    const validated = validateEnvelope({ version: 1, observations: huge });
    if (!validated) throw new Error("expected envelope");
    applyEnvelope(state, validated.envelope, { entryId: "e1" });
    expect(state.records.size).toBe(32);
    expect(state.truncatedInputs).toBe(0);
  });
});

describe("A06: 本地文档读取绑定", () => {
  it("工作区内 Markdown 成功绑定", () => {
    const root = workspace();
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "docs", "ok.md"), "# ok\n");
    const result = createReadBinding("docs/ok.md", root);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(confirmReadBinding(result.binding)).toBe(true);
      writeFileSync(join(root, "docs", "ok.md"), "# changed content\n");
      expect(confirmReadBinding(result.binding)).toBe(false);
    }
  });

  it("越界、symlink、秘密文件、非 Markdown 全部拒绝", () => {
    const root = workspace();
    const outside = workspace();
    mkdirSync(join(root, "docs"));
    writeFileSync(join(outside, "outside.md"), "# outside\n");
    writeFileSync(join(root, "docs", "ok.md"), "# ok\n");
    writeFileSync(join(root, "main.ts"), "export {};\n");
    writeFileSync(join(root, ".env"), "TOKEN=1\n");
    symlinkSync(join(outside, "outside.md"), join(root, "docs", "link.md"));
    symlinkSync(join(root, "docs"), join(root, "linkdir"));

    expect(createReadBinding(join(outside, "outside.md"), root)).toEqual({ ok: false, reason: "outside_cwd" });
    expect(createReadBinding("docs/link.md", root)).toEqual({ ok: false, reason: "symlink" });
    expect(createReadBinding("linkdir/ok.md", root)).toEqual({ ok: false, reason: "symlink" });
    expect(createReadBinding(".env", root)).toEqual({ ok: false, reason: "secret_path" });
    expect(createReadBinding("main.ts", root)).toEqual({ ok: false, reason: "not_markdown" });
    expect(createReadBinding("docs", root)).toEqual({ ok: false, reason: "not_regular_file" });
  });

  it("两个合法工作树来源保持独立", () => {
    const first = workspace();
    const second = workspace();
    mkdirSync(join(first, "docs"));
    mkdirSync(join(second, "docs"));
    writeFileSync(join(first, "docs", "same.md"), "# a\n");
    writeFileSync(join(second, "docs", "same.md"), "# b\n");
    const a = createReadBinding("docs/same.md", first);
    const b = createReadBinding("docs/same.md", second);
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) expect(a.binding.absolutePath).not.toBe(b.binding.absolutePath);
  });
});
