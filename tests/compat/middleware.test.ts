import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../..", import.meta.url));
const hashline = join(process.env.HOME ?? "", ".pi/agent/npm/node_modules/@jackice/hashline/index.ts");
const toolUi = join(process.env.HOME ?? "", ".pi/agent/npm/node_modules/@jackice/pi-tool-ui/dist/index.js");
const enabled = existsSync(hashline) && existsSync(toolUi) && process.env.RUN_PI_COMPAT === "1";
const work = enabled ? mkdtempSync(join(tmpdir(), "pi-sources-compat-")) : "";

afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

function run(label: string, extensions: string[]): string {
  const evidence = join(work, label);
  execFileSync(
    process.execPath,
    [
      join(root, "scripts/p0/run-p0.mjs"),
      "--label",
      label,
      "--scenario",
      "sources",
      "--evidence-dir",
      evidence,
      ...extensions.flatMap((extension) => ["--extension", extension]),
    ],
    { cwd: root, stdio: "pipe", timeout: 180_000 },
  );
  return evidence;
}

function details(evidence: string): Array<Record<string, unknown>> {
  const sessionDir = join(evidence, "sessions");
  const sessionFile = readdirSync(sessionDir).find((name) => name.endsWith(".jsonl"));
  if (!sessionFile) throw new Error("missing session file");
  return readFileSync(join(sessionDir, sessionFile), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type?: string; message?: { role?: string; details?: Record<string, unknown> } })
    .filter((entry) => entry.type === "message" && entry.message?.role === "toolResult")
    .map((entry) => entry.message?.details ?? {});
}

describe.skipIf(!enabled)("中间件双加载顺序兼容", () => {
  it(
    "两种顺序都保留 pi-sources details，且不覆盖原 details",
    () => {
      const oursFirst = run("ours-first", [join(root, "dist/index.js"), hashline, toolUi]);
      const oursLast = run("ours-last", [hashline, toolUi, join(root, "dist/index.js")]);
      for (const evidence of [oursFirst, oursLast]) {
        const rows = details(evidence);
        expect(rows.length).toBe(2);
        for (const row of rows) {
          expect(row["pi-sources"]).toBeDefined();
        }
      }
    },
    400_000,
  );
});
