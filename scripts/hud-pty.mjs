#!/usr/bin/env node
/**
 * HUD 非交互 PTY 验收：在隔离 tmux server 中运行已安装候选包，
 * 按列宽驱动真实 Pi 屏幕并断言单行 HUD 合同。
 *
 * 必填环境：
 *   PI_SOURCES_TEST_PACKAGE_DIR  已安装候选包根目录（含 package.json 与 dist）
 *   PI_SOURCES_TEST_PI_BIN       可执行 Pi 绝对路径
 *   PI_SOURCES_TEST_FIXTURE_DIR  本次临时 fixture 根目录
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, "g");
const GLYPH = "\u{F02D}";

function fail(message) {
  console.error(`FAIL: ${message}`);
  process.exit(1);
}

function env(name) {
  const value = process.env[name];
  if (!value) fail(`缺少环境变量 ${name}`);
  return value;
}

function resolveInputs() {
  const packageDir = resolve(env("PI_SOURCES_TEST_PACKAGE_DIR"));
  const piBin = resolve(env("PI_SOURCES_TEST_PI_BIN"));
  const fixtureDir = resolve(env("PI_SOURCES_TEST_FIXTURE_DIR"));
  if (!existsSync(join(packageDir, "package.json")) || !existsSync(join(packageDir, "dist", "index.js"))) {
    fail(`候选包无效：${packageDir}`);
  }
  if (!existsSync(piBin)) fail(`Pi 可执行文件不存在：${piBin}`);
  mkdirSync(fixtureDir, { recursive: true });
  return { packageDir, piBin, fixtureDir };
}

function writeFixture(fixtureDir, withSources, packageDir, config, withMedia = false) {
  const docs = join(fixtureDir, "docs");
  const sessions = join(fixtureDir, "sessions");
  const agent = join(fixtureDir, "agent");
  for (const dir of [docs, sessions, agent]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(docs, "a.md"), "# A\n");
  writeFileSync(join(docs, "b.md"), "# B\n");
  writeFileSync(join(fixtureDir, "pi-sources.json"), `${JSON.stringify(config)}\n`);
  const header = JSON.stringify({
    type: "session",
    version: 3,
    id: "hud-pty-fixture",
    timestamp: "2026-12-10T00:00:00.000Z",
    cwd: fixtureDir,
  });
  const lines = [header];
  if (withSources) {
    for (const [index, name] of ["a.md", "b.md"].entries()) {
      lines.push(
        JSON.stringify({
          type: "message",
          id: `m${index + 1}`,
          parentId: index === 0 ? null : `m${index}`,
          timestamp: `2026-12-10T00:00:0${index + 1}.000Z`,
          message: {
            role: "toolResult",
            toolCallId: `c${index + 1}`,
            toolName: "read",
            content: [{ type: "text", text: `# ${name}` }],
            details: {
              "pi-sources": {
                version: 1,
                observations: [
                  {
                    kind: "document",
                    uri: `file://${join(docs, name)}`,
                    evidence: "accessed",
                    adapter: "document",
                  },
                ],
              },
            },
            isError: false,
          },
        }),
      );
    }
  }
  if (withMedia) {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR4nGP4z8DAAMIM////ZwAAHu8E/KPItPcAAAAASUVORK5CYII=";
    const sha = createHash("sha256").update(Buffer.from(png, "base64")).digest("hex");
    const userIndex = lines.length;
    lines.push(
      JSON.stringify({
        type: "message",
        id: `u${userIndex}`,
        parentId: withSources ? `m${userIndex - 1}` : null,
        timestamp: "2026-12-10T00:00:03.000Z",
        message: {
          role: "user",
          content: [
            { type: "text", text: "media fixture" },
            { type: "image", mimeType: "image/png", data: png },
          ],
          timestamp: 1796860803000,
        },
      }),
    );
    lines.push(
      JSON.stringify({
        type: "custom",
        id: `c${userIndex + 1}`,
        parentId: `u${userIndex}`,
        timestamp: "2026-12-10T00:00:04.000Z",
        customType: "pi-prompt.attachments",
        data: {
          version: 1,
          userEntryId: `u${userIndex}`,
          attachments: [
            {
              imageIndex: 0,
              kind: "image",
              title: "Clipboard image",
              mimeType: "image/png",
              imageSha256: sha,
              width: 2,
              height: 2,
            },
          ],
        },
      }),
    );
  }
  const sessionPath = join(sessions, "hud-pty.jsonl");
  writeFileSync(sessionPath, `${lines.join("\n")}\n`);
  writeFileSync(join(agent, "settings.json"), JSON.stringify({ packages: [packageDir] }));
  return { sessionPath, agent, config: join(fixtureDir, "pi-sources.json") };
}

function tmux(server, args, options = {}) {
  return execFileSync("tmux", ["-L", server, "-f", "/dev/null", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
}

function stripAnsi(text) {
  return text.replace(ANSI, "");
}

function waitForFrame(server, session, predicate, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    last = stripAnsi(tmux(server, ["capture-pane", "-p", "-t", session]));
    if (predicate(last)) return last;
    sleep(200);
  }
  throw new Error(`等待屏幕条件超时，最后画面：\n${last}`);
}

function waitForStableFrame(server, session, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  let previous = "";
  while (Date.now() < deadline) {
    const frame = stripAnsi(tmux(server, ["capture-pane", "-p", "-t", session]));
    if (frame.trim().length > 0 && frame === previous) return frame;
    previous = frame;
    sleep(300);
  }
  throw new Error(`等待稳定画面超时，最后画面：\n${previous}`);
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function hudLine(frame) {
  return frame
    .split("\n")
    .map((line) => line.replace(/\r$/, ""))
    .find((line) => line.includes(`${GLYPH} Sources`) || /^ ?Sources \d/.test(line) || line.startsWith(" S:"));
}

const phases = [
  { width: 120, expected: `${GLYPH} Sources 2 │ 2 accessed · 0 linked` },
  { width: 25, expected: `${GLYPH} Sources 2 │ A:2 · L:0` },
  { width: 20, expected: `${GLYPH} Sources 2` },
  { width: 13, expected: `${GLYPH} Sources 2` },
  { width: 12, expected: "Sources 2" },
  { width: 5, expected: "S:2" },
  { width: 4, expected: undefined },
  { width: 120, expected: `${GLYPH} Sources 2 │ 2 accessed · 0 linked` },
];

function runSession(server, session, command, env, steps, log) {
  tmux(server, ["new-session", "-d", "-s", session, "-x", "120", "-y", "40", command], { env });
  for (const step of steps) {
    if (step.command) {
      tmux(server, ["send-keys", "-t", session, "-l", step.command]);
      for (let index = 0; index < (step.enter ?? 1); index += 1) {
        tmux(server, ["send-keys", "-t", session, "Enter"]);
        if (index + 1 < (step.enter ?? 1)) sleep(150);
      }
      waitForFrame(server, session, (text) => text.includes(step.expect));
      log.push(`PASS command=${JSON.stringify(step.command)} expect=${JSON.stringify(step.expect)}`);
      continue;
    }
    if (step.keys) {
      for (const key of step.keys) tmux(server, ["send-keys", "-t", session, key]);
      if (step.expect) {
        waitForFrame(server, session, (text) => text.includes(step.expect));
        log.push(`PASS keys=${JSON.stringify(step.keys)} expect=${JSON.stringify(step.expect)}`);
      }
      continue;
    }
    tmux(server, ["resize-window", "-t", session, "-x", String(step.width), "-y", "40"]);
    const expect = step.expected;
    const frame =
      expect === undefined
        ? waitForStableFrame(server, session)
        : waitForFrame(server, session, (text) => hudLine(text)?.trim() === expect);
    const line = hudLine(frame);
    if (expect === undefined ? line !== undefined : line?.trim() !== expect) {
      throw new Error(`W=${step.width} 预期 ${expect ?? "无 HUD"}，实测 ${line ?? "无 HUD"}`);
    }
    const ansiFrame = tmux(server, ["capture-pane", "-p", "-e", "-t", session]);
    const colored =
      line !== undefined &&
      ansiFrame.split("\n").some((entry) => stripAnsi(entry) === line && entry.includes(ESC));
    const shown = line?.trim() ?? "无 HUD";
    log.push(`PASS W=${step.width} line=${JSON.stringify(shown)} ansi=${colored}`);
  }
  tmux(server, ["kill-session", "-t", session]);
}

function main() {
  const inputs = resolveInputs();
  const log = [];
  const server = `pihud-${process.pid}-${Date.now()}`;
  const captureLog = join(inputs.fixtureDir, "hud-pty.log");
  try {
    const cases = [
      {
        name: "sources",
        withSources: true,
        config: {},
        steps: [...phases, { command: "/sources status", expect: "Sources: 2 unique" }],
      },
      {
        name: "ascii",
        withSources: true,
        config: { hudIcons: false },
        steps: [
          { width: 120, expected: "Sources 2 | 2 accessed / 0 linked" },
          { width: 23, expected: "Sources 2 | A:2 / L:0" },
          { width: 20, expected: "Sources 2" },
        ],
      },
      { name: "empty", withSources: false, config: {}, steps: [{ width: 120, expected: undefined }] },
      {
        name: "media",
        withSources: true,
        withMedia: true,
        config: {},
        steps: [
          { width: 120, expected: `${GLYPH} Sources 3 │ 1 attached · 2 accessed · 0 linked` },
          { width: 27, expected: `${GLYPH} Sources 3 │ T:1 A:2 L:0` },
          { width: 20, expected: `${GLYPH} Sources 3` },
          { command: "/sources status", expect: "Attached: 1" },
        ],
      },
      {
        name: "media-panel",
        withSources: true,
        withMedia: true,
        config: {},
        steps: [
          { command: "/sources", enter: 2, expect: "Clipboard image" },
          { keys: [], expect: "Size: 2×2" },
          { keys: ["Tab"], expect: "[Attached]" },
          { keys: ["Enter"], expect: "Attachment details only" },
        ],
      },
    ];
    const version = execFileSync(inputs.piBin, ["--version"], { encoding: "utf8" }).trim();
    log.push(`pi=${version} package=${inputs.packageDir}`);
    for (const testCase of cases) {
      const fixture = writeFixture(
        join(inputs.fixtureDir, testCase.name),
        testCase.withSources,
        inputs.packageDir,
        testCase.config,
        testCase.withMedia === true,
      );
      const command = [
        inputs.piBin,
        "--agent-dir",
        fixture.agent,
        "--session",
        fixture.sessionPath,
        "--offline",
        "--tui-mode",
        "regular",
        "--no-mcp",
        "--no-skills",
        "--no-prompt-templates",
        "--no-context-files",
      ]
        .map((part) => `'${part.replaceAll("'", "'\\''")}'`)
        .join(" ");
      const childEnv = {
        ...process.env,
        TERM: "xterm-256color",
        PI_CODING_AGENT_DIR: fixture.agent,
        PI_SOURCES_CONFIG: fixture.config,
      };
      runSession(server, `hud-${testCase.name}`, command, childEnv, testCase.steps, log);
    }
    console.log(log.join("\n"));
    console.log(`PASS hud pty (${server})`);
  } catch (error) {
    writeFileSync(captureLog, `${log.join("\n")}\n${error.stack ?? error}\n`);
    console.error(`FAIL: ${error.message}`);
    console.error(`复现材料：${captureLog}`);
    process.exitCode = 1;
  } finally {
    try {
      tmux(server, ["kill-server"]);
    } catch {
      // server 已退出
    }
  }
}

main();
