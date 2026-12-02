import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { copyText, openUri } from "../../src/ui/actions.js";

const roots: string[] = [];
const originalPath = process.env.PATH;
afterEach(() => {
  process.env.PATH = originalPath;
  delete process.env.OPEN_ARGS;
  delete process.env.COPY_OUT;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fakeBin(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-sources-bin-"));
  roots.push(root);
  writeFileSync(join(root, "open"), '#!/bin/sh\nprintf "%s\\n" "$@" > "$OPEN_ARGS"\n');
  writeFileSync(join(root, "pbcopy"), '#!/bin/sh\ncat > "$COPY_OUT"\n');
  chmodSync(join(root, "open"), 0o755);
  chmodSync(join(root, "pbcopy"), 0o755);
  return root;
}

describe("A38/A39: 平台动作", () => {
  it("只通过 argv 打开 URL，并返回真实成功", async () => {
    if (process.platform !== "darwin") return;
    const bin = fakeBin();
    const out = join(bin, "open-args.txt");
    process.env.PATH = `${bin}:${originalPath ?? ""}`;
    process.env.OPEN_ARGS = out;
    await expect(openUri("https://example.com/a")).resolves.toEqual({ ok: true });
    expect(readFileSync(out, "utf8").trim()).toBe("https://example.com/a");
  });

  it("复制通过 stdin 传给平台工具", async () => {
    if (process.platform !== "darwin") return;
    const bin = fakeBin();
    const out = join(bin, "clipboard.txt");
    process.env.PATH = `${bin}:${originalPath ?? ""}`;
    process.env.COPY_OUT = out;
    await expect(copyText("https://example.com/copy")).resolves.toEqual({ ok: true });
    expect(readFileSync(out, "utf8")).toBe("https://example.com/copy");
  });

  it("不支持或失败时明确返回失败", async () => {
    await expect(openUri("javascript:alert(1)")).resolves.toEqual({ ok: false, reason: "unsupported_protocol" });
    process.env.PATH = join(tmpdir(), "pi-sources-empty-path");
    if (process.platform === "darwin") {
      const result = await copyText("x");
      expect(result.ok).toBe(false);
    }
  });
});
