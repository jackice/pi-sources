import assert from "node:assert/strict";
import crypto, { createHash } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { deflateSync } from "node:zlib";

import { projectBranch, type ProjectionEntry, type ProjectionResult } from "../src/core/projection.js";
import { type SourcesState } from "../src/core/types.js";
import { DEFAULT_CONFIG } from "../src/pi/config.js";
import { SourcesController, type SessionContextLike } from "../src/pi/controller.js";
import { extractAssistantLinks } from "../src/adapters/assistant.js";

// H0-only synthetic probe. No Pi startup, config/session reads, network, or model calls.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const runId = new Date().toISOString().replace(/[:.]/g, "-");
const outputPath = resolve(root, `docs/evidence/media-integration/h0-i-samples-${runId}.json`);
const rounds = 20;
const sourceCount = 1999; // Leave one slot below the existing hard 2000-source limit.
const historyToolEntries = sourceCount * 5;
const hash = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

function syntheticPng(): Buffer {
  const width = 512;
  const height = 512;
  const pixels = Buffer.alloc(height * (1 + width * 3));
  let seed = 0x12345678;
  for (let y = 0; y < height; y += 1) {
    for (let x = 1; x <= width * 3; x += 1) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      pixels[y * (1 + width * 3) + x] = seed & 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB, no interlacing; deterministic noise avoids tiny compressible fixtures.
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(pixels)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const png = syntheticPng();
const imageData = png.toString("base64");
const image = { type: "image", mimeType: "image/png", data: imageData };
const uri = (index: number): string => `https://example.com/h0/source/${index}`;
function tool(id: string, parentId: string | null, index: number): ProjectionEntry {
  return {
    type: "message", id, parentId,
    message: {
      role: "toolResult", toolName: "bash", isError: false,
      details: { "pi-sources": { version: 1, observations: [
        { kind: "web", uri: uri(index), evidence: "accessed", adapter: "media-h0" },
      ] } },
    },
  };
}
function user(id: string, parentId: string | null, withImage = false): ProjectionEntry {
  return {
    type: "message", id, parentId,
    message: { role: "user", content: withImage ? [image] : [{ type: "text", text: "synthetic plain append" }] },
  };
}
const base: ProjectionEntry[] = [];
for (let index = 0; index < historyToolEntries; index += 1) {
  base.push(tool(`h${index}`, base.at(-1)?.id ?? null, index % sourceCount));
  if ([1998, 3997, 5996, 7995].includes(index)) {
    base.push(user(`history-image-${index}`, base.at(-1)!.id, true));
  }
}
const baseLeaf = base.at(-1)!.id;
const plain = [...base, user("append-plain", baseLeaf)];
const source = [...base, tool("append-source", baseLeaf, sourceCount)];
const media = [...base, user("append-image", baseLeaf, true)];
const assistant: ProjectionEntry = {
  type: "message", id: "turn-assistant", parentId: "turn-user",
  message: { role: "assistant", content: [{ type: "text", text: "no links" }] },
};
const turn = [...base, user("turn-user", baseLeaf), assistant];

interface Calls {
  getEntries: number; getBranch: number; branchEntriesReturned: number;
  getLeafId: number; getSessionId: number; getEntry: number; hudUpdates: number; hudClears: number;
}
function calls(): Calls {
  return { getEntries: 0, getBranch: 0, branchEntriesReturned: 0, getLeafId: 0, getSessionId: 0, getEntry: 0, hudUpdates: 0, hudClears: 0 };
}
interface Harness {
  controller: SourcesController;
  ctx: SessionContextLike;
  setBranch(next: readonly ProjectionEntry[]): void;
  reset(): void;
  counts(): Calls;
}
interface Cursor {
  leafId: string | null;
  lastProjectedEntryId: string | null;
}
function harness(initial: readonly ProjectionEntry[]): Harness {
  let branch = initial;
  let counts = calls();
  let byId = new Map(branch.map((entry) => [entry.id, entry]));
  const controller = new SourcesController({ ...DEFAULT_CONFIG, maxSources: 2000, allowPrivateHosts: true });
  controller.attachHud({ update: () => { counts.hudUpdates += 1; }, clear: () => { counts.hudClears += 1; } });
  const ctx: SessionContextLike = {
    cwd: root, mode: "print",
    sessionManager: {
      getEntries: () => { counts.getEntries += 1; return branch; },
      getBranch: () => { counts.getBranch += 1; counts.branchEntriesReturned += branch.length; return branch; },
      getLeafId: () => { counts.getLeafId += 1; return branch.at(-1)?.id ?? null; },
      getSessionId: () => { counts.getSessionId += 1; return "synthetic-h0-i"; },
      getEntry: (id) => { counts.getEntry += 1; return byId.get(id); },
    },
    ui: { notify: () => {} },
  };
  return {
    controller, ctx,
    setBranch(next: readonly ProjectionEntry[]) { branch = next; byId = new Map(next.map((entry) => [entry.id, entry])); },
    reset() { counts = calls(); },
    counts: () => ({ ...counts }),
  };
}
function cursor(controller: SourcesController): Cursor {
  // Observation only; not a public API or a suggested integration surface.
  const internal = controller as unknown as { leafId: string | null; lastProjectedEntryId?: string };
  return { leafId: internal.leafId, lastProjectedEntryId: internal.lastProjectedEntryId ?? null };
}
function snapshot(state: SourcesState): string {
  return JSON.stringify({
    records: [...state.records.values()].map((record) => ({ ...record, evidence: [...record.evidence].sort() }))
      .sort((left, right) => left.id.localeCompare(right.id)),
    skippedObservations: state.skippedObservations, omittedObservations: state.omittedObservations,
    rejectedObservations: state.rejectedObservations, unknownEnvelopeVersions: state.unknownEnvelopeVersions,
    truncatedInputs: state.truncatedInputs, nextObservationSequence: state.nextObservationSequence,
  });
}
const canonicalBase = snapshot(projectBranch(base, undefined, { leafId: baseLeaf }).state);
assert.equal(JSON.parse(canonicalBase).records.length, sourceCount);

const caseNames = ["cold_rebuild", "append_plain", "append_tool_source", "append_image_old_ignores_media", "repeat_refresh_1", "repeat_refresh_2", "turn_end_plain_fast_path"] as const;
type CaseName = typeof caseNames[number];
async function prepare(name: CaseName) {
  const h = harness(base);
  if (name !== "cold_rebuild") await h.controller.onSessionStart(h.ctx);
  if (name === "append_plain") h.setBranch(plain);
  if (name === "append_tool_source") h.setBranch(source);
  if (name === "append_image_old_ignores_media") h.setBranch(media);
  if (name === "turn_end_plain_fast_path") h.setBranch(turn);
  if (name === "repeat_refresh_2") await h.controller.refresh(h.ctx);
  h.reset();
  return h;
}
async function execute(name: CaseName, h: Harness): Promise<ProjectionResult | undefined> {
  if (name === "cold_rebuild") { await h.controller.onSessionStart(h.ctx); return; }
  if (name === "turn_end_plain_fast_path") {
    await h.controller.onTurnEnd({
      outcome: "completed", messageEntryId: assistant.id, toolResultEntryIds: [],
      toolResults: [], message: assistant.message as { role: string; content: unknown },
    }, h.ctx);
    return;
  }
  return h.controller.refresh(h.ctx);
}

interface Sample {
  round: number; order: number; case: CaseName; elapsedMs: number;
  heapUsedBefore: number; heapUsedAfter: number; heapUsedDelta: number;
  rssBefore: number; rssAfter: number; calls: Calls; totalSources: number;
  mode: string; cursor: Cursor; stateMatchesRebuild: boolean;
}
const samples: Sample[] = [];
const started = performance.now();
// Timing uses ordinary objects. Trace proxies/hash hooks below are deliberately separate.
for (let round = 0; round < rounds; round += 1) {
  const order = [...caseNames.slice(round % caseNames.length), ...caseNames.slice(0, round % caseNames.length)];
  for (let index = 0; index < order.length; index += 1) {
    const name = order[index]!;
    const h = await prepare(name);
    const before = process.memoryUsage();
    const start = performance.now();
    const result = await execute(name, h);
    const elapsedMs = performance.now() - start;
    const after = process.memoryUsage();
    const target = name === "append_plain" ? plain : name === "append_tool_source" ? source : name === "append_image_old_ignores_media" ? media : name === "turn_end_plain_fast_path" ? turn : base;
    const rebuilt = projectBranch(target, undefined, { leafId: target.at(-1)!.id });
    const equal = snapshot(h.controller.getState()) === snapshot(rebuilt.state);
    assert.equal(equal, true, `${name}: sequential baseline must match rebuild`);
    samples.push({ round, order: index, case: name, elapsedMs,
      heapUsedBefore: before.heapUsed, heapUsedAfter: after.heapUsed, heapUsedDelta: after.heapUsed - before.heapUsed,
      rssBefore: before.rss, rssAfter: after.rss, calls: h.counts(), totalSources: h.controller.getCounts().total,
      mode: result?.mode ?? (name === "cold_rebuild" ? "session_start_rebuild" : "turn_end"),
      cursor: cursor(h.controller), stateMatchesRebuild: equal,
    });
    h.controller.onSessionShutdown();
  }
}

// Trace only directly observable reads/calls. These are NOT claimed as instruction counts.
async function trace(name: CaseName) {
  const h = await prepare(name);
  const target = name === "append_plain" ? plain : name === "append_tool_source" ? source : name === "append_image_old_ignores_media" ? media : name === "turn_end_plain_fast_path" ? turn : base;
  const metrics = { inputArrayElementReads: 0, entryIdReads: 0, entryParentIdReads: 0, entryTypeReads: 0,
    entryMessageReads: 0, messageRoleReads: 0, messageContentReads: 0, imageDataReads: 0,
    createHashCalls: 0, base64BufferDecodeCalls: 0 };
  const touched = new Set<string>();
  const messageCache = new WeakMap<object, object>();
  const traceMessage = (message: object): object => {
    const cached = messageCache.get(message);
    if (cached) return cached;
    const proxy = new Proxy(message, { get(value, key, receiver) {
      if (key === "role") metrics.messageRoleReads += 1;
      if (key === "content") metrics.messageContentReads += 1;
      return Reflect.get(value, key, receiver);
    } });
    messageCache.set(message, proxy);
    return proxy;
  };
  const tracedImage = new Proxy(image, { get(value, key, receiver) {
    if (key === "data") metrics.imageDataReads += 1;
    return Reflect.get(value, key, receiver);
  } });
  const entries = target.map((entry) => {
    // Include historical and appended images, without proxying text blocks.
    const message = entry.message as Record<string, unknown> | undefined;
    const withImageProxy = Array.isArray(message?.content) && message.content.includes(image)
      ? { ...entry, message: { ...message, content: message.content.map((block) => block === image ? tracedImage : block) } }
      : entry;
    return new Proxy(withImageProxy, { get(value, key, receiver) {
      touched.add(value.id);
      if (key === "id") metrics.entryIdReads += 1;
      if (key === "parentId") metrics.entryParentIdReads += 1;
      if (key === "type") metrics.entryTypeReads += 1;
      if (key === "message") {
        metrics.entryMessageReads += 1;
        const valueMessage = Reflect.get(value, key, receiver);
        return valueMessage !== null && typeof valueMessage === "object" ? traceMessage(valueMessage) : valueMessage;
      }
      return Reflect.get(value, key, receiver);
    } });
  });
  const branch = new Proxy(entries, { get(value, key, receiver) {
    if (typeof key === "string" && /^\d+$/.test(key)) metrics.inputArrayElementReads += 1;
    return Reflect.get(value, key, receiver);
  } });
  h.setBranch(branch);
  h.reset();
  // setBranch's indexing is fixture setup, not a refresh visit.
  for (const key of Object.keys(metrics) as (keyof typeof metrics)[]) metrics[key] = 0;
  touched.clear();
  const originalCreateHash = crypto.createHash;
  const originalFrom = Buffer.from;
  crypto.createHash = ((...args: Parameters<typeof originalCreateHash>) => {
    metrics.createHashCalls += 1;
    return originalCreateHash(...args);
  }) as typeof originalCreateHash;
  Buffer.from = ((...args: unknown[]) => {
    if (args[1] === "base64" || args[1] === "base64url") metrics.base64BufferDecodeCalls += 1;
    return Reflect.apply(originalFrom, Buffer, args);
  }) as typeof Buffer.from;
  syncBuiltinESMExports();
  let result: ProjectionResult | undefined;
  try { result = await execute(name, h); }
  finally { crypto.createHash = originalCreateHash; Buffer.from = originalFrom; syncBuiltinESMExports(); }
  const observation = { case: name, ...metrics, uniqueEntriesTouched: touched.size, calls: h.counts(),
    projectedEntryCount: result?.projectedEntryIds.length ?? (name === "cold_rebuild" ? base.length : null),
    mode: result?.mode ?? name, cursor: cursor(h.controller), totalSources: h.controller.getCounts().total };
  h.controller.onSessionShutdown();
  return observation;
}
const traces = [];
for (const name of caseNames) traces.push(await trace(name));
assert.equal(traces.find((row) => row.case === "append_tool_source")!.createHashCalls, 1, "hash hook positive control");

async function staleBranchProbe(switchSession: boolean) {
  const h = harness(base);
  await h.controller.onSessionStart(h.ctx);
  const gate = Promise.withResolvers<typeof extractAssistantLinks>();
  const entered = Promise.withResolvers<void>();
  // Existing tests also replace this loader. Only delay the real extractor's availability;
  // do not replace projection/reducer/extractor behavior, sleep, or patch live app state.
  const internal = h.controller as unknown as { loadAssistantLinks: () => Promise<typeof extractAssistantLinks> };
  internal.loadAssistantLinks = () => { entered.resolve(); return gate.promise; };
  const aTool = tool("branch-a-tool", baseLeaf, sourceCount);
  const aAssistant: ProjectionEntry = {
    type: "message", id: "branch-a-assistant", parentId: aTool.id,
    message: { role: "assistant", content: [{ type: "text", text: `[late A](${uri(0)})` }] },
  };
  const a = [...base, aTool, aAssistant];
  const b = [...base, user("branch-b-user", baseLeaf)];
  const initialLive = h.controller.getState();
  const stateOf = (stage: string) => ({ stage, cursor: cursor(h.controller), sources: h.controller.getCounts(),
    sameInitialStateObject: h.controller.getState() === initialLive,
    containsBranchA: [...h.controller.getState().records.values()].some((record) => record.uri === uri(sourceCount)),
    firstRecord: [...h.controller.getState().records.values()].filter((record) => record.uri === uri(0))
      .map((record) => ({ observationCount: record.observationCount, lastEntryId: record.lastEntryId,
        evidence: [...record.evidence].sort() }))[0],
    stateSha256: hash(snapshot(h.controller.getState())) });
  const sequence = [stateOf("initial")];
  h.setBranch(a);
  const pending = h.controller.refresh(h.ctx);
  await entered.promise;
  sequence.push(stateOf("A_waiting_for_real_link_extractor"));
  h.setBranch(b);
  if (switchSession) await h.controller.onSessionStart(h.ctx);
  else await h.controller.refresh(h.ctx);
  sequence.push(stateOf("B_refresh_completed_before_A"));
  const beforeLateHud = h.counts().hudUpdates;
  gate.resolve(extractAssistantLinks);
  await pending;
  sequence.push(stateOf("A_completed_late"));
  const expected = projectBranch(b, undefined, { leafId: b.at(-1)!.id });
  const expectedSnapshot = snapshot(expected.state);
  const matches = snapshot(h.controller.getState()) === expectedSnapshot;
  const observed = { scenario: switchSession ? "new_generation_control" : "same_session_branch_switch",
    loader: "instance-private loadAssistantLinks delayed; resolves actual extractAssistantLinks",
    sequence, expectedCursor: b.at(-1)!.id, expectedStateSha256: hash(expectedSnapshot),
    finalStateMatchesBranchBRebuild: matches, finalCursorMatchesBranchB: cursor(h.controller).lastProjectedEntryId === b.at(-1)!.id,
    hudUpdatesAfterLateA: h.counts().hudUpdates - beforeLateHud };
  h.controller.onSessionShutdown();
  return observed;
}
const races = [await staleBranchProbe(false), await staleBranchProbe(true)];

// Actual retained heap with --expose-gc; no fabricated bytes/source multiplier.
const gc = (globalThis as typeof globalThis & { gc?: () => void }).gc;
const retained = [];
if (gc) {
  for (let index = 0; index < 3; index += 1) {
    const h = harness(base);
    gc(); gc();
    const before = process.memoryUsage();
    await h.controller.onSessionStart(h.ctx);
    gc(); gc();
    const after = process.memoryUsage();
    retained.push({ index, sources: h.controller.getCounts().total,
      heapUsedBefore: before.heapUsed, heapUsedAfter: after.heapUsed, heapUsedDelta: after.heapUsed - before.heapUsed,
      rssBefore: before.rss, rssAfter: after.rss });
    h.controller.onSessionShutdown();
  }
}
const percentile = (values: number[], p: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)]!;
};
const summary = caseNames.map((name) => {
  const rows = samples.filter((row) => row.case === name);
  return { case: name, n: rows.length, p50Ms: percentile(rows.map((row) => row.elapsedMs), 0.5),
    p95Ms: percentile(rows.map((row) => row.elapsedMs), 0.95), maxMs: Math.max(...rows.map((row) => row.elapsedMs)),
    maxPositiveHeapDeltaBytes: Math.max(0, ...rows.map((row) => row.heapUsedDelta)),
    maxRssBytes: Math.max(...rows.map((row) => row.rssAfter)) };
});
const sourceFiles = ["src/core/projection.ts", "src/pi/controller.ts", "src/core/types.ts", "src/core/registry.ts", "src/adapters/assistant.ts", "src/pi/config.ts"];
const report = {
  schemaVersion: 1, generatedAt: new Date().toISOString(),
  command: "node --expose-gc --import tsx scripts/media-h0-projection.ts",
  environment: { node: process.version, platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model,
    logicalCpuCount: cpus().length, gcExposed: Boolean(gc),
    dependencies: { tsx: JSON.parse(readFileSync(resolve(root, "node_modules/tsx/package.json"), "utf8")).version } },
  baseline: { repository: "pi-sources", commitProvidedByAssignment: "b873cb9667edf88e4794616cd8f5526f9c1b6bd2",
    sourceHashes: Object.fromEntries(sourceFiles.map((file) => [file, hash(readFileSync(resolve(root, file)))])),
    scriptSha256: hash(readFileSync(fileURLToPath(import.meta.url))) },
  fixture: { description: "synthetic V1 web toolResult branch; 1999 unique URIs repeated five times; four historic image messages",
    oldSources: sourceCount, toolEntries: historyToolEntries, totalEntries: base.length, baseLeaf,
    baseNormalizedStateSha256: hash(canonicalBase), image: { kind: "deterministic RGB PNG", width: 512, height: 512,
      decodedFileBytes: png.length, base64Characters: imageData.length, sha256: hash(png), historicalImageBlocks: 4,
      appendImageBlocks: 1, totalHistoricalDecodedFileBytes: png.length * 4 },
    config: { ...DEFAULT_CONFIG, allowPrivateHosts: true },
    privacy: "synthetic only; no user sessions, config files, paths, secrets, image payload, or network access recorded" },
  method: { rounds, interleaving: "rotate seven cases by round; all 20 samples kept including first-use outliers",
    timing: "ordinary-object controller operation only; fixture creation, initial-state preparation, snapshot comparison, and tracing excluded",
    coldMeaning: "fresh SourcesController/state; process/JIT/filesystem caches NOT flushed; not startup or OS-cache-cold",
    manager: "in-memory compatible branch manager; getBranch returns current array without host ancestor-walk cost",
    memory: "per-operation process.memoryUsage deltas are allocation/GC pressure, NOT retained heap; 3 separate GC retained samples; fixture/manager/controller constructed before retained baseline",
    trace: "separate Proxy property/array reads, node:crypto.createHash and Buffer.from(base64) hooks; no performance numbers taken under hooks",
    hud: "real controller count/update, no-op HudPort sink; not terminal rendering",
    stateEquivalence: "all records including observationCount/sequence/evidence plus diagnostic counters; cursor separately recorded",
    race: "deterministic explicit promise barrier at existing asynchronous loader; real extractor; no timeout/sleep; not real Pi host scheduling" },
  summary, traces, retainedHeap: { status: gc ? "MEASURED" : "NOT_RUN", samples: retained }, races,
  samples,
  gates: { h4CandidatePerformance: "NOT_RUN", a27CandidateEquivalence: "NOT_RUN", realHostAsyncBranchRace: "NOT_RUN",
    sameSessionOldBranchIsolation: races[0]!.finalStateMatchesBranchBRebuild && races[0]!.finalCursorMatchesBranchB ? "NO_VIOLATION_OBSERVED" : "FAIL",
    mediaProjection: "UNSUPPORTED_OLD_VERSION_IGNORES_MEDIA", startupHeapHudExistingGates: "NOT_RUN" },
  process: { elapsedMs: performance.now() - started, maxRssKiB: process.resourceUsage().maxRSS },
};
mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({ output: outputPath, summary,
  traces, retainedHeap: report.retainedHeap, races: races.map(({ sequence: _sequence, ...row }) => row),
  gates: report.gates, elapsedMs: report.process.elapsedMs }, null, 2)}\n`);
