// P0 编排器：启动本地 fixture 与离线 provider，跑一次真实 Pi，并收集证据。
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const fixtureRoot = join(root, "fixtures/p0/wiki");
const providerScript = join(root, "scripts/p0/fake-provider.mjs");
const providerExtension = join(root, "scripts/p0/provider.ts");
const probeExtension = join(root, "scripts/p0/probe.ts");
const wrapper = join(root, "bin/pi-sources-surf.mjs");

function parseArgs(argv) {
  const options = {
    label: "run",
    scenario: "sources",
    workDir: join(root, ".p0/work"),
    evidenceDir: join(root, ".p0/evidence"),
    prompt: "Collect sources for this task.",
    withProbe: false,
    resumeSession: undefined,
    forkSession: undefined,
    keepSession: true,
    messageLimit: undefined,
    contextWindow: 16000,
    docPath: "docs/notes.md",
    timeoutMs: 120_000,
    extensions: [],
    mode: undefined,
  };
  while (argv.length > 0) {
    const token = argv.shift();
    const next = () => {
      const value = argv.shift();
      if (value === undefined) throw new Error(`missing value for ${token}`);
      return value;
    };
    switch (token) {
      case "--label":
        options.label = next();
        break;
      case "--scenario":
        options.scenario = next();
        break;
      case "--work-dir":
        options.workDir = resolve(next());
        break;
      case "--evidence-dir":
        options.evidenceDir = resolve(next());
        break;
      case "--prompt":
        options.prompt = next();
        break;
      case "--probe":
        options.withProbe = true;
        break;
      case "--resume":
        options.resumeSession = resolve(next());
        break;
      case "--fork":
        options.forkSession = resolve(next());
        break;
      case "--no-session":
        options.keepSession = false;
        break;
      case "--message-limit":
        options.messageLimit = Number(next());
        break;
      case "--context-window":
        options.contextWindow = Number(next());
        break;
      case "--doc":
        options.docPath = next();
        break;
      case "--extension":
        options.extensions.push(resolve(next()));
        break;
      case "--mode":
        options.mode = next();
        break;
      default:
        throw new Error(`unknown argument: ${token}`);
    }
  }
  return options;
}

function staticServer() {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/large.html") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<title>Large Fixture</title><p>${"large page content ".repeat(20000)}</p>`);
      return;
    }
    const path = url.pathname === "/" ? "/index.html" : url.pathname;
    if (path.includes("..")) {
      res.writeHead(400);
      res.end("bad request");
      return;
    }
    try {
      const body = readFileSync(join(fixtureRoot, path));
      res.writeHead(200, { "content-type": path.endsWith(".html") ? "text/html; charset=utf-8" : "text/plain" });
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
    const child = spawn(process.execPath, [providerScript], {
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
    child.stderr.on("data", (chunk) => {
      output += chunk;
      process.stderr.write(chunk);
    });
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
      reject(new Error(`provider exited early with ${code}`));
    });
  });
}

function runPi({ cwd, agentDir, sessionDir, port, options, extraArgs, env }) {
  const args = [
    "--no-extensions",
    "--no-skills",
    "--no-context-files",
    "--no-prompt-templates",
    "--no-themes",
    "--no-mcp",
    "--session-dir",
    sessionDir,
    "-e",
    providerExtension,
  ];
  if (options.withProbe) args.push("-e", probeExtension);
  for (const extension of options.extensions) args.push("-e", extension);
  if (options.mode) args.push("--mode", options.mode);
  args.push("--provider", "p0", "--model", "fake");
  if (!options.keepSession) args.push("--no-session");
  if (options.resumeSession) args.push("--session", options.resumeSession);
  if (options.forkSession) args.push("--fork", options.forkSession);
  args.push("-p", options.prompt, ...(extraArgs ?? []));
  return new Promise((resolveRun, reject) => {
    const child = spawn("pi", args, {
      cwd,
      env: {
        ...process.env,
        P0_PROVIDER_PORT: String(port),
        P0_LOG: join(options.evidenceDir, `${options.label}-events.jsonl`),
        PI_SOURCES_ALLOW_LOOPBACK: "1",
        PI_CODING_AGENT_DIR: agentDir,
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`pi timed out after ${options.timeoutMs}ms`));
    }, options.timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolveRun({ code, stdout, stderr });
    });
  });
}

function newestSession(sessionDir) {
  try {
    const files = readdirSync(sessionDir)
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => join(sessionDir, name));
    files.sort((a, b) => a.localeCompare(b));
    return files.at(-1);
  } catch {
    return undefined;
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  mkdirSync(options.evidenceDir, { recursive: true });
  mkdirSync(options.workDir, { recursive: true });
  const docsDir = join(options.workDir, "docs");
  mkdirSync(docsDir, { recursive: true });
  writeFileSync(
    join(docsDir, "notes.md"),
    "# Notes\n\nAlpha source note.\n\n- item one\n- item two\n",
  );
  writeFileSync(
    join(docsDir, "big.md"),
    `# Big document\n\n${Array.from({ length: 1200 }, (_, index) => `line ${index + 1}: ${"lorem ipsum dolor sit amet ".repeat(6)}`).join("\n")}\n`,
  );
  writeFileSync(join(docsDir, "ok.md"), "# ok\n");
  writeFileSync(join(docsDir, "small.md"), "# small\n");
  writeFileSync(join(options.workDir, "main.ts"), "export {};\n");
  writeFileSync(join(options.workDir, ".env"), "TOKEN=secret\n");
  const outside = join(dirname(options.workDir), "outside.md");
  writeFileSync(outside, "# outside\n");
  rmSync(join(docsDir, "link.md"), { force: true });
  symlinkSync(outside, join(docsDir, "link.md"));
  const agentDir = join(options.evidenceDir, "agent");
  const sessionDir = join(options.evidenceDir, "sessions");
  const captureDir = join(options.evidenceDir, "captures");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(sessionDir, { recursive: true });
  mkdirSync(captureDir, { recursive: true });

  const fixture = await staticServer();
  const fixturePort = fixture.address().port;
  const surfUrl = `http://127.0.0.1:${fixturePort}/`;
  const surfSession = `pi-sources-p0-${options.label.replace(/[^a-zA-Z0-9._-]/g, "-")}`;
  const provider = await startProvider({
    P0_PORT: "0",
    P0_SCENARIO: options.scenario,
    P0_CAPTURE_DIR: captureDir,
    P0_RUN_LABEL: options.label,
    P0_DOC_PATH: options.docPath,
    P0_SURF_URL: surfUrl,
    P0_SURF_SESSION: surfSession,
    P0_WRAPPER: wrapper,
    P0_CONTEXT_WINDOW: String(options.contextWindow),
    ...(options.messageLimit === undefined ? {} : { P0_MESSAGE_LIMIT: String(options.messageLimit) }),
  });

  let run;
  try {
    run = await runPi({
      cwd: options.workDir,
      agentDir,
      sessionDir,
      port: provider.port,
      options,
      env: {},
      extraArgs: [],
    });
  } finally {
    provider.child.kill("SIGKILL");
    fixture.closeAllConnections();
    fixture.close();
  }

  const sessionFile = options.resumeSession ?? newestSession(sessionDir);
  const report = {
    label: options.label,
    scenario: options.scenario,
    withProbe: options.withProbe,
    surfUrl,
    surfSession,
    fixturePort,
    providerPort: provider.port,
    exitCode: run.code,
    stdout: run.stdout,
    stderr: run.stderr,
    sessionFile,
    workDir: options.workDir,
    capturedRequests: readdirSync(captureDir).filter((name) => name.startsWith(`${options.label}-`)).length,
    at: new Date().toISOString(),
  };
  if (sessionFile) {
    report.sessionRelative = relative(root, sessionFile);
    try {
      report.entries = readFileSync(sessionFile, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    } catch {
      report.entries = [];
    }
  }
  writeFileSync(join(options.evidenceDir, `${options.label}-report.json`), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(
    `${JSON.stringify(
      {
        label: options.label,
        exitCode: run.code,
        sessionFile: report.sessionRelative,
        capturedRequests: report.capturedRequests,
        entries: report.entries?.length ?? 0,
      },
      null,
      2,
    )}\n`,
  );
  process.exit(run.code ?? 0);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exitCode = 1;
});
