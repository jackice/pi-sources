import { performance } from "node:perf_hooks";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { emptySourcesState, type SourceEnvelopeV1, type SourceObservationV1, buildEnvelope } from "../../src/core/types.js";
import { projectBranch, type ProjectionEntry } from "../../src/core/projection.js";
import { applyEnvelope, sortedRecords } from "../../src/core/registry.js";
import { normalizeHttpUri } from "../../src/core/normalize.js";
import { parseSurfCommand, parseSurfEnvelope } from "../../src/adapters/surf.js";
import { DEFAULT_CONFIG, type SourcesConfig } from "../../src/pi/config.js";
import { SourcesController } from "../../src/pi/controller.js";
import { filterSources, renderPanel } from "../../src/ui/view.js";

const outDir = join(process.cwd(), "bench", "raw");
mkdirSync(outDir, { recursive: true });

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? 0;
}

interface SummaryRow {
  name: string;
  p50: number;
  p95: number;
  p99: number;
}

function summarize(name: string, samples: number[]): SummaryRow {
  return {
    name,
    p50: Number(percentile(samples, 50).toFixed(4)),
    p95: Number(percentile(samples, 95).toFixed(4)),
    p99: Number(percentile(samples, 99).toFixed(4)),
  };
}

function observation(index: number): SourceObservationV1 {
  return {
    kind: index % 5 === 0 ? "github" : "web",
    uri: `https://example.com/source/${index}`,
    evidence: index % 3 === 0 ? "cited" : "accessed",
    adapter: "bench",
    title: `Source ${index}`,
  };
}

function toolResultEntry(index: number, uri: string): ProjectionEntry {
  const envelope: SourceEnvelopeV1 = {
    version: 1,
    observations: [{ kind: "web", uri, evidence: "accessed", adapter: "bench" }],
  };
  return {
    type: "message",
    id: `e${index}`,
    parentId: index === 0 ? null : `e${index - 1}`,
    message: {
      role: "toolResult",
      toolName: "read",
      isError: false,
      details: { "pi-sources": envelope },
    },
  };
}

function a43(): SummaryRow[] {
  const benchConfig: SourcesConfig = { ...DEFAULT_CONFIG, allowPrivateHosts: true };
  const controller = new SourcesController(benchConfig);
  const ctx = {
    cwd: process.cwd(),
    mode: "tui" as const,
    sessionManager: {
      getEntries: () => [],
      getBranch: () => [],
      getLeafId: () => null,
      getSessionId: () => "bench",
    },
    ui: { setWidget: () => {}, notify: () => {} },
  };
  controller.onSessionStart(ctx);

  const unrelated: number[] = [];
  for (let index = 0; index < 11_000; index += 1) {
    const start = performance.now();
    controller.onToolResult({
      toolName: "bash",
      toolCallId: `u${index}`,
      input: { command: "echo hi" },
      content: [{ type: "text", text: "hi" }],
      details: undefined,
      isError: false,
    });
    unrelated.push(performance.now() - start);
  }

  const hot: number[] = [];
  const command = parseSurfCommand("pi-sources-surf read https://example.com/source");
  const payload = JSON.stringify({
    piSourcesSurf: 1,
    ok: true,
    data: { url: "https://example.com/source", title: "Source", content: "body", contentStatus: "ready" },
  });
  const mergeState = emptySourcesState();
  for (let index = 0; index < 10_000; index += 1) {
    const start = performance.now();
    const envelope = parseSurfEnvelope([{ type: "text", text: payload }]);
    const data = envelope?.data;
    const url = data !== null && typeof data === "object" && "url" in data ? data.url : undefined;
    const normalized = typeof url === "string" ? normalizeHttpUri(url) : undefined;
    if (!command || !normalized?.ok) throw new Error("unexpected adapter failure");
    const built = buildEnvelope(
      Array.from({ length: 32 }, (_, offset) => ({
        ...observation(offset),
        uri: `${normalized.uri}/${offset}`,
      })),
    );
    applyEnvelope(mergeState, built.envelope, { entryId: `e${index}` });
    hot.push(performance.now() - start);
  }

  const worst: number[] = [];
  const longUri = `https://example.com/${"a".repeat(1900)}`;
  const worstObservations = Array.from({ length: 32 }, (_, index) => ({
    kind: "web" as const,
    uri: `${longUri}/${index}`,
    evidence: "accessed" as const,
    adapter: "bench",
  }));
  for (let index = 0; index < 10_000; index += 1) {
    const start = performance.now();
    buildEnvelope(worstObservations);
    worst.push(performance.now() - start);
  }

  return [
    summarize("A43 unrelated tool event (ms)", unrelated.slice(1000)),
    summarize("A43 adapter hot path (ms)", hot),
    summarize("A43 worst legal input (ms)", worst),
  ];
}

function buildBranch(entryCount: number, sourceCount: number): ProjectionEntry[] {
  const entries: ProjectionEntry[] = [];
  for (let index = 0; index < entryCount; index += 1) {
    entries.push(toolResultEntry(index, `https://example.com/source/${index % sourceCount}`));
  }
  return entries;
}

function a44(): SummaryRow[] {
  const entries = buildBranch(10_000, 1000);
  const samples: number[] = [];
  for (let run = 0; run < 30; run += 1) {
    const start = performance.now();
    projectBranch(entries, undefined, { leafId: "e9999", maxSources: 2000 });
    samples.push(performance.now() - start);
  }
  return [summarize("A44 rebuild 1000 sources / 10000 entries (ms)", samples)];
}

async function a45(): Promise<SummaryRow[]> {
  const measure = async (count: number): Promise<number> => {
    const controller = new SourcesController({ ...DEFAULT_CONFIG, maxSources: 2000 });
    let leaf = "";
    const ctx = {
      cwd: process.cwd(),
      mode: "print" as const,
      sessionManager: {
        getEntries: (): ProjectionEntry[] => {
          throw new Error("normal append must not scan the branch");
        },
        getBranch: (): ProjectionEntry[] => {
          throw new Error("normal append must not scan the branch");
        },
        getLeafId: () => leaf,
        getSessionId: () => "bench",
      },
      ui: { setWidget: () => {}, notify: () => {} },
    };
    const start = performance.now();
    for (let index = 0; index < count; index += 1) {
      const toolCallId = `t${index}`;
      const payload = {
        piSourcesSurf: 1,
        ok: true,
        data: {
          url: `https://example.com/source/${index % 50}`,
          title: "Source",
          content: "body",
          contentStatus: "ready",
        },
      };
      controller.onToolResult({
        toolName: "bash",
        toolCallId,
        input: { command: "pi-sources-surf read https://example.com/source" },
        content: [{ type: "text", text: JSON.stringify(payload) }],
        details: undefined,
        isError: false,
      });
      leaf = `e${index}`;
      await controller.onTurnEnd(
        {
          messageEntryId: `a${index}`,
          toolResultEntryIds: [`e${index}`],
          message: { role: "assistant", content: [] },
          toolResults: [{ toolCallId }],
        },
        ctx,
      );
    }
    return performance.now() - start;
  };
  await measure(1000);
  const five = await measure(5000);
  const ten = await measure(10_000);
  return [
    summarize("A45 5000 appends (ms)", [five]),
    summarize("A45 10000 appends (ms)", [ten]),
    summarize("A45 ratio", [ten / five]),
  ];
}

function a46(): SummaryRow[] {
  const records = Array.from({ length: 1000 }, (_, index) => ({
    id: `r${index}`,
    kind: "web" as const,
    uri: `https://example.com/source/${index}`,
    title: `Source ${index}`,
    evidence: new Set(["accessed" as const]),
    firstEntryId: `e${index}`,
    lastEntryId: `e${index}`,
    locators: [],
    observationCount: 1,
  }));
  const state = { ...emptySourcesState(), records: new Map(records.map((record) => [record.id, record])) };
  const samples: number[] = [];
  for (let run = 0; run < 200; run += 1) {
    const start = performance.now();
    const filtered = filterSources(sortedRecords(state), "all", run % 2 === 0 ? "" : "source 9");
    renderPanel({
      records: filtered,
      state,
      width: 80,
      filter: "all",
      query: run % 2 === 0 ? "" : "source 9",
      selected: run % 12,
      page: Math.floor((run % 12) / 12),
    });
    samples.push(performance.now() - start);
  }
  return [summarize("A46 search/render 1000 sources (ms)", samples)];
}

const results = [...a43(), ...a44(), ...(await a45()), ...a46()];
const rows = ["name,p50,p95,p99", ...results.map((row) => `${row.name},${row.p50},${row.p95},${row.p99}`)];
writeFileSync(join(outDir, "core.csv"), `${rows.join("\n")}\n`);
writeFileSync(join(outDir, "core.json"), `${JSON.stringify(results, null, 2)}\n`);
process.stdout.write(`${rows.join("\n")}\n`);

const gates = [
  { name: "A43 unrelated tool event P95 <= 0.1", value: results[0]?.p95 ?? Infinity, limit: 0.1 },
  { name: "A43 adapter hot path P95 <= 2", value: results[1]?.p95 ?? Infinity, limit: 2 },
  { name: "A43 worst legal input P95 <= 10", value: results[2]?.p95 ?? Infinity, limit: 10 },
  { name: "A44 rebuild P95 <= 100", value: results[3]?.p95 ?? Infinity, limit: 100 },
  { name: "A45 growth ratio <= 2.5", value: results[6]?.p95 ?? Infinity, limit: 2.5 },
  { name: "A46 render P95 <= 16", value: results[7]?.p95 ?? Infinity, limit: 16 },
];
const failed = gates.filter((gate) => gate.value > gate.limit);
if (failed.length > 0) {
  process.stderr.write(`FAILED: ${failed.map((gate) => `${gate.name} (${gate.value})`).join(", ")}\n`);
  process.exitCode = 1;
}
