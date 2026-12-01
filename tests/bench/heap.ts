import { performance } from "node:perf_hooks";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { emptySourcesState, type SourceEnvelopeV1 } from "../../src/core/types.js";
import { projectBranch, type ProjectionEntry } from "../../src/core/projection.js";
import { DEFAULT_CONFIG } from "../../src/pi/config.js";
import { SourcesController } from "../../src/pi/controller.js";
import { SourcesPanel } from "../../src/ui/view.js";

declare const gc: (() => void) | undefined;

function collect(): void {
  if (typeof gc === "function") {
    gc();
    gc();
  }
}

function heapMiB(): number {
  collect();
  return process.memoryUsage().heapUsed / (1024 * 1024);
}

function entry(index: number): ProjectionEntry {
  const envelope: SourceEnvelopeV1 = {
    version: 1,
    observations: [
      {
        kind: "web",
        uri: `https://example.com/source/${index % 1000}`,
        evidence: "accessed",
        adapter: "bench",
      },
    ],
  };
  return {
    type: "message",
    id: `e${index}`,
    parentId: index === 0 ? null : `e${index - 1}`,
    message: { role: "toolResult", toolName: "read", isError: false, details: { "pi-sources": envelope } },
  };
}

const entries = Array.from({ length: 10_000 }, (_, index) => entry(index));
const rawProjection = projectBranch(entries, undefined, { leafId: "e9999" });
const retainedProjection = rawProjection.state.records.size;
const projectionBytes = Buffer.byteLength(JSON.stringify(entries), "utf8");

collect();
const beforeProjection = heapMiB();
const state = projectBranch(entries, undefined, { leafId: "e9999" }).state;
const afterProjection = heapMiB();
const retainedSources = state.records.size;
if (retainedSources !== retainedProjection) throw new Error("projection changed");

collect();
const beforeCycles = heapMiB();
for (let cycle = 0; cycle < 100; cycle += 1) {
  const controller = new SourcesController(DEFAULT_CONFIG);
  const ctx = {
    cwd: process.cwd(),
    mode: "print" as const,
    sessionManager: {
      getEntries: () => [],
      getBranch: () => [],
      getLeafId: () => null,
      getSessionId: () => `s${cycle}`,
    },
    ui: { setWidget: () => {}, notify: () => {} },
  };
  controller.onSessionStart(ctx);
  controller.onSessionShutdown(ctx);
  const panel = new SourcesPanel({
    state: emptySourcesState(),
    handlers: { onOpen: async () => ({ ok: true }), onCopy: async () => ({ ok: true }) },
    matchesKey: () => false,
    done: () => {},
    requestRender: () => {},
  });
  panel.render(80);
  panel.invalidate();
}
const afterCycles = heapMiB();

const report = {
  projectionHeapMiB: Number((afterProjection - beforeProjection).toFixed(3)),
  cyclesHeapMiB: Number((afterCycles - beforeCycles).toFixed(3)),
  retainedSources,
  projectionBytes,
  sampleMs: Number(
    (() => {
      const start = performance.now();
      projectBranch(entries, undefined, { leafId: "e9999" });
      return performance.now() - start;
    })().toFixed(3),
  ),
};
const dir = join(process.cwd(), "bench", "raw");
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "heap.json"), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
if (report.projectionHeapMiB > 5) {
  process.stderr.write(`FAILED: A44 retained heap ${report.projectionHeapMiB} MiB > 5 MiB\n`);
  process.exitCode = 1;
}
if (report.cyclesHeapMiB > 2) {
  process.stderr.write(`FAILED: A47 cycle heap ${report.cyclesHeapMiB} MiB > 2 MiB\n`);
  process.exitCode = 1;
}
