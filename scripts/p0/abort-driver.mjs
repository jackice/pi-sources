// P0 中止场景：工具结果已提交、助手响应未完成时中止，验证已提交事实保留且不伪造。
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { RpcClient } from "@earendil-works/pi-coding-agent";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const evidenceDir = resolve(process.argv[2] ?? join(root, ".p0/abort"));
const workDir = resolve(process.argv[3] ?? join(root, ".p0/abort-work"));
for (const dir of [evidenceDir, workDir, join(workDir, "docs"), join(evidenceDir, "agent"), join(evidenceDir, "sessions")]) {
  mkdirSync(dir, { recursive: true });
}
writeFileSync(join(workDir, "docs", "ok.md"), "# ok\n");

function staticServer() {
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<title>Abort Fixture</title><p>abort page</p>");
  });
  return new Promise((resolveServer) => {
    server.listen(0, "127.0.0.1", () => resolveServer(server));
  });
}

function startProvider() {
  return new Promise((resolveProvider, reject) => {
    const child = spawn(process.execPath, [join(root, "scripts/p0/fake-provider.mjs")], {
      env: { ...process.env, P0_PORT: "0", P0_SCENARIO: "slow", P0_DOC_PATH: "docs/ok.md" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stderr.on("data", (chunk) => process.stderr.write(chunk));
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const match = /P0_PROVIDER_PORT=(\d+)/.exec(output);
      if (match) resolveProvider({ child, port: Number(match[1]) });
    });
    child.on("exit", (code) => reject(new Error(`provider exited ${code}`)));
  });
}

const fixture = await staticServer();
const provider = await startProvider();
const client = new RpcClient({
  cliPath: join(root, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js"),
  cwd: workDir,
  env: {
    P0_PROVIDER_PORT: String(provider.port),
    P0_LOG: join(evidenceDir, "events.jsonl"),
    P0_NO_ENVELOPE: "1",
    PI_SOURCES_ALLOW_LOOPBACK: "1",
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
    join(evidenceDir, "agent"),
    "--session-dir",
    join(evidenceDir, "sessions"),
    "-e",
    join(root, "scripts/p0/provider.ts"),
    "-e",
    join(root, "scripts/p0/probe.ts"),
    "-e",
    join(root, "dist/index.js"),
  ],
});

const report = { steps: [] };
try {
  await client.start();
  await client.prompt("Abort test");
  let entries = [];
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const state = await client.getEntries();
    entries = state.entries;
    if (entries.some((entry) => entry.type === "message" && entry.message?.role === "toolResult")) break;
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 100));
  }
  report.steps.push({ step: "beforeAbort", entries: entries.length });
  await client.abort();
  await client.waitForIdle(15_000).catch(() => {});
  const after = await client.getEntries();
  const toolResults = after.entries.filter((entry) => entry.type === "message" && entry.message?.role === "toolResult");
  const assistants = after.entries.filter((entry) => entry.type === "message" && entry.message?.role === "assistant");
  report.steps.push({
    step: "afterAbort",
    leafId: after.leafId,
    entries: after.entries.length,
    toolResults: toolResults.map((entry) => ({
      id: entry.id,
      isError: entry.message?.isError,
      details: entry.message?.details?.["pi-sources"]?.observations?.length ?? 0,
    })),
    assistantStopReasons: assistants.map((entry) => entry.message?.stopReason),
  });
} finally {
  await client.stop().catch(() => {});
  provider.child.kill("SIGKILL");
  fixture.closeAllConnections();
  fixture.close();
}
writeFileSync(join(evidenceDir, "abort-report.json"), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
process.exit(0);
