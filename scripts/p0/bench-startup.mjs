// A42 冷启动 A/B：同一 Pi、同一 provider、空 Session，仅切换 pi-sources。
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const evidenceDir = join(root, ".p0/startup");
const workDir = join(evidenceDir, "work");
const agentDir = join(evidenceDir, "agent");
const sessionDir = join(evidenceDir, "sessions");
for (const dir of [workDir, agentDir, sessionDir]) mkdirSync(dir, { recursive: true });

function startProvider() {
  return new Promise((resolveProvider, reject) => {
    const child = spawn(process.execPath, [join(root, "scripts/p0/fake-provider.mjs")], {
      env: {
        ...process.env,
        P0_PORT: "0",
        P0_SCENARIO: "hello",
        P0_CAPTURE_DIR: join(evidenceDir, "captures"),
        P0_RUN_LABEL: "startup",
      },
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

function runPi(port, loadExtension) {
  const args = [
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
  ];
  if (loadExtension) args.push("-e", join(root, "dist/index.js"));
  args.push("--provider", "p0", "--model", "fake", "-p", "Hello");
  const start = performance.now();
  return new Promise((resolveRun, reject) => {
    const child = spawn("pi", args, {
      cwd: workDir,
      env: { ...process.env, P0_PROVIDER_PORT: String(port), PI_SOURCES_ALLOW_LOOPBACK: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolveRun({ code, ms: performance.now() - start, stderr }));
  });
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? 0;
}

function assertOk(result, label) {
  if (result.code !== 0) {
    throw new Error(`${label} exited ${result.code}: ${result.stderr.slice(-500)}`);
  }
}

const provider = await startProvider();
const pairs = [];
try {
  assertOk(await runPi(provider.port, false), "warmup-baseline");
  assertOk(await runPi(provider.port, true), "warmup-enabled");
  for (let round = 0; round < 30; round += 1) {
    const baseline = await runPi(provider.port, false);
    const enabled = await runPi(provider.port, true);
    assertOk(baseline, `baseline-${round}`);
    assertOk(enabled, `enabled-${round}`);
    pairs.push({ round, baselineMs: baseline.ms, enabledMs: enabled.ms, deltaMs: enabled.ms - baseline.ms });
  }
} finally {
  provider.child.kill("SIGKILL");
}

const deltas = pairs.map((pair) => pair.deltaMs);
const report = {
  samples: pairs.length,
  deltaP50Ms: Number(percentile(deltas, 50).toFixed(3)),
  deltaP95Ms: Number(percentile(deltas, 95).toFixed(3)),
  deltaP99Ms: Number(percentile(deltas, 99).toFixed(3)),
  pairs,
};
const rawDir = join(root, "bench/raw");
mkdirSync(rawDir, { recursive: true });
writeFileSync(join(rawDir, "startup.json"), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({ ...report, pairs: undefined }, null, 2)}\n`);
if (report.deltaP95Ms > 30) {
  process.stderr.write(`FAILED: A42 cold start P95 ${report.deltaP95Ms}ms > 30ms\n`);
  process.exitCode = 1;
}
process.exit(process.exitCode ?? 0);
