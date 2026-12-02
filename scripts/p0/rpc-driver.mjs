// P0 RPC 驱动：同一进程内验证分支、压缩、fork 与模式行为。
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { RpcClient } from "@earendil-works/pi-coding-agent";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const fixtureRoot = join(root, "fixtures/p0/wiki");
const evidenceDir = resolve(process.argv[2] ?? join(root, ".p0/rpc"));
const workDir = resolve(process.argv[3] ?? join(root, ".p0/rpc-work"));
const agentDir = join(evidenceDir, "agent");
const sessionDir = join(evidenceDir, "sessions");
mkdirSync(evidenceDir, { recursive: true });
mkdirSync(workDir, { recursive: true });
mkdirSync(agentDir, { recursive: true });
mkdirSync(sessionDir, { recursive: true });
const docsDir = join(workDir, "docs");
mkdirSync(docsDir, { recursive: true });
writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 500 } }));
writeFileSync(join(docsDir, "notes.md"), "# Notes\n\nAlpha source note.\n\n- item one\n- item two\n");
writeFileSync(
  join(docsDir, "big.md"),
  `# Big document\n\n${Array.from({ length: 1800 }, (_, index) => `line ${index + 1}: ${"lorem ipsum dolor sit amet ".repeat(8)}`).join("\n")}\n`,
);

function staticServer() {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname === "/" ? "/index.html" : url.pathname;
    try {
      const body = readFileSync(join(fixtureRoot, path));
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end("not found");
    }
  });
  return new Promise((resolveServer) => {
    server.listen(0, "127.0.0.1", () => resolveServer(server));
  });
}

function startProvider(env) {
  return new Promise((resolveProvider, reject) => {
    const child = spawn(process.execPath, [join(root, "scripts/p0/fake-provider.mjs")], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("provider did not start"));
    }, 10_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => process.stderr.write(chunk));
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const match = /P0_PROVIDER_PORT=(\d+)/.exec(output);
      if (match) {
        clearTimeout(timer);
        resolveProvider({ child, port: Number(match[1]) });
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`provider exited with ${code}`));
    });
  });
}

function chainOf(entries, leafId) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const chain = [];
  let cursor = leafId;
  while (cursor) {
    const entry = byId.get(cursor);
    if (!entry) break;
    chain.push(entry);
    cursor = entry.parentId;
  }
  return chain.reverse();
}

function toolEntries(entries) {
  return entries.filter((entry) => entry.type === "message" && entry.message?.role === "toolResult");
}

async function main() {
  const fixture = await staticServer();
  const fixturePort = fixture.address().port;
  const surfUrl = `http://127.0.0.1:${fixturePort}/`;
  const provider = await startProvider({
    P0_PORT: "0",
    P0_SCENARIO: "sources",
    P0_CAPTURE_DIR: join(evidenceDir, "captures"),
    P0_RUN_LABEL: "rpc",
    P0_DOC_PATH: "docs/big.md",
    P0_SURF_URL: surfUrl,
    P0_SURF_SESSION: "pi-sources-p0-rpc",
    P0_WRAPPER: join(root, "bin/pi-sources-surf.mjs"),
    P0_CONTEXT_WINDOW: "128000",
  });

  const client = new RpcClient({
    cliPath: join(root, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js"),
    cwd: workDir,
    env: {
      P0_PROVIDER_PORT: String(provider.port),
      P0_LOG: join(evidenceDir, "events.jsonl"),
      P0_NO_ENVELOPE: "1",
      PI_SOURCES_ALLOW_LOOPBACK: "1",
      P0_CONTEXT_WINDOW: "128000",
    },
    provider: "p0",
    model: "fake",
    args: [
      "--no-extensions",
      "--no-skills",
      "--no-context-files",
      "--no-prompt-templates",
      "--no-themes",
      "--no-mcp",
      "--agent-dir",
      agentDir,
      "--session-dir",
      sessionDir,
      "-e",
      join(root, "scripts/p0/provider.ts"),
      "-e",
      join(root, "scripts/p0/probe.ts"),
      "-e",
      join(root, "dist/index.js"),
    ],
  });

  const report = { mode: "rpc", surfUrl, fixturePort, providerPort: provider.port, steps: [] };
  try {
    await client.start();
    report.steps.push({ step: "commands", commands: await client.getCommands() });
    await client.promptAndWait("Collect sources", undefined, 60_000);
    for (const index of [1, 2, 3]) {
      await client.promptAndWait(`Follow-up ${index}`, undefined, 60_000);
    }
    let entries = (await client.getEntries()).entries;
    const originalSessionFile = (await client.getState()).sessionFile;
    report.steps.push({ step: "initial", leafId: (await client.getEntries()).leafId, entries: entries.length });

    const toolResults = toolEntries(entries);
    const readResult = toolResults.find((entry) => entry.message?.toolName === "read");
    const surfResult = toolResults.find((entry) => entry.message?.toolName === "bash");
    const assistantIds = entries
      .filter((entry) => entry.type === "message" && entry.message?.role === "assistant")
      .map((entry) => entry.id);
    const beforeSurf = assistantIds[1];
    const finalAssistant = assistantIds.at(-1);
    if (!readResult || !surfResult || !beforeSurf || !finalAssistant) throw new Error("missing initial entries");

    const sourceUser = entries
      .filter((entry) => entry.type === "message" && entry.message?.role === "user")
      .at(-1);
    if (sourceUser && originalSessionFile) {
      const originalCount = entries.length;
      const forked = await client.fork(sourceUser.id);
      const inherited = chainOf((await client.getEntries()).entries, (await client.getEntries()).leafId);
      await client.promptAndWait("Fork follow-up", undefined, 60_000);
      const inFork = await client.getEntries();
      await client.switchSession(originalSessionFile);
      const restored = await client.getEntries();
      report.steps.push({
        step: "forkIndependent",
        cancelled: forked.cancelled,
        inheritedRead: inherited.some((entry) => entry.id === readResult.id),
        inheritedSurf: inherited.some((entry) => entry.id === surfResult.id),
        forkEntries: inFork.entries.length,
        originalEntriesBefore: originalCount,
        originalEntriesAfter: restored.entries.length,
        originalLeaf: restored.leafId,
      });
    }

    await client.prompt(`/p0-navigate ${beforeSurf}`);
    const atTarget = await client.getEntries();
    report.steps.push({
      step: "navigate",
      leafId: atTarget.leafId,
      matchesTarget: atTarget.leafId === beforeSurf,
    });

    await client.promptAndWait("Branch B only", undefined, 60_000);
    const branchB = await client.getEntries();
    const chainB = chainOf(branchB.entries, branchB.leafId);
    report.steps.push({
      step: "branchB",
      leafId: branchB.leafId,
      chainIds: chainB.map((entry) => entry.id),
      hasSurf: chainB.some((entry) => entry.id === surfResult.id),
      hasRead: chainB.some((entry) => entry.id === readResult.id),
    });

    await client.prompt(`/p0-navigate ${finalAssistant}`);
    const branchA = await client.getEntries();
    const chainA = chainOf(branchA.entries, branchA.leafId);
    report.steps.push({
      step: "branchA",
      leafId: branchA.leafId,
      chainIds: chainA.map((entry) => entry.id),
      hasSurf: chainA.some((entry) => entry.id === surfResult.id),
    });

    const statsBefore = await client.getSessionStats();
    report.steps.push({ step: "statsBefore", stats: statsBefore });
    let compaction;
    try {
      compaction = await client.compact();
    } catch (error) {
      report.steps.push({ step: "compactError", message: String(error) });
      compaction = { error: String(error) };
    }
    const afterCompact = await client.getEntries();
    const compactToolResults = toolEntries(afterCompact.entries);
    report.steps.push({
      step: "compact",
      summaryBytes: JSON.stringify(compaction).length,
      entries: afterCompact.entries.length,
      toolResultIds: compactToolResults.map((entry) => entry.id),
      readDetails: compactToolResults.find((entry) => entry.id === readResult.id)?.message?.details,
      surfDetails: compactToolResults.find((entry) => entry.id === surfResult.id)?.message?.details,
    });

    const compactUser = afterCompact.entries
      .filter((entry) => entry.type === "message" && entry.message?.role === "user")
      .at(-1);
    if (compactUser) {
      const forkedAfterCompact = await client.fork(compactUser.id);
      const forkEntries = await client.getEntries();
      const forkChain = chainOf(forkEntries.entries, forkEntries.leafId);
      report.steps.push({
        step: "forkAfterCompact",
        cancelled: forkedAfterCompact.cancelled,
        entries: forkEntries.entries.length,
        hasRead: forkChain.some((entry) => entry.id === readResult.id),
        hasSurf: forkChain.some((entry) => entry.id === surfResult.id),
      });
    }
      if (originalSessionFile) await client.switchSession(originalSessionFile);
    const forkTarget = branchA.entries.find((entry) => entry.type === "message" && entry.message?.role === "user");
    if (forkTarget) {
      const forked = await client.fork(forkTarget.id);
      const forkEntries = await client.getEntries();
      const forkChain = chainOf(forkEntries.entries, forkEntries.leafId);
      report.steps.push({
        step: "fork",
        cancelled: forked.cancelled,
        text: forked.text.slice(0, 60),
        entries: forkEntries.entries.length,
        chainIds: forkChain.map((entry) => entry.id),
        hasSurf: forkChain.some((entry) => entry.id === surfResult.id),
      });
    }
    report.sessionDir = sessionDir;
  } finally {
    await client.stop().catch(() => {});
    provider.child.kill("SIGKILL");
    fixture.closeAllConnections();
    fixture.close();
  }
  writeFileSync(join(evidenceDir, "rpc-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exit(0);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(1);
});
