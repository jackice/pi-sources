import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../..", import.meta.url));
const enabled = process.env.RUN_PI_INTEGRATION === "1";
const work = enabled ? mkdtempSync(join(tmpdir(), "pi-sources-int-")) : "";

afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

describe.skipIf(!enabled)("真实 Pi 会话", () => {
  it(
    "采集详情持久化、分支隔离、压缩保留与 fork 继承",
    () => {
      const evidence = join(work, "evidence");
      execFileSync(process.execPath, [join(root, "scripts/p0/rpc-driver.mjs"), evidence, join(work, "cwd")], {
        cwd: root,
        stdio: "pipe",
        timeout: 240_000,
      });
      const report = JSON.parse(readFileSync(join(evidence, "rpc-report.json"), "utf8")) as {
        steps: Array<Record<string, unknown>>;
      };
      const initial = report.steps.find((step) => step.step === "initial");
      expect(Number(initial?.entries)).toBeGreaterThan(6);
      expect(report.steps.find((step) => step.step === "navigate")?.matchesTarget).toBe(true);
      expect(report.steps.find((step) => step.step === "branchB")?.hasSurf).toBe(false);
      expect(report.steps.find((step) => step.step === "branchA")?.hasSurf).toBe(true);
      const compact = report.steps.find((step) => step.step === "compact") as
        | { toolResultIds?: unknown; readDetails?: unknown; surfDetails?: unknown }
        | undefined;
      expect(Array.isArray(compact?.toolResultIds)).toBe(true);
      expect(Array.isArray(compact?.toolResultIds) ? compact.toolResultIds.length : 0).toBeGreaterThan(0);
      expect(compact?.readDetails).toBeDefined();
      expect(compact?.surfDetails).toBeDefined();
      const fork = report.steps.find((step) => step.step === "fork");
      expect(fork?.hasSurf).toBe(false);
    },
    250_000,
  );
});
