// P0 离线 provider：按固定脚本返回工具调用与最终回答，并保存收到的请求。
// 仅用于 P0 证据采集，不进入发布包。
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const port = Number(process.env.P0_PORT ?? 0);
const scenario = process.env.P0_SCENARIO ?? "sources";
const captureDir = process.env.P0_CAPTURE_DIR;
const label = process.env.P0_RUN_LABEL ?? "run";
const docPath = process.env.P0_DOC_PATH ?? "docs/notes.md";
const surfUrl = process.env.P0_SURF_URL ?? "http://127.0.0.1:8765/";
const surfSession = process.env.P0_SURF_SESSION ?? "pi-sources-p0";
const wrapperPath = process.env.P0_WRAPPER ?? "bin/pi-sources-surf.mjs";
const messageLimit = process.env.P0_MESSAGE_LIMIT;

if (captureDir) mkdirSync(captureDir, { recursive: true });
let requestCount = 0;

function capture(body) {
  requestCount += 1;
  if (!captureDir) return;
  writeFileSync(join(captureDir, `${label}-${String(requestCount).padStart(3, "0")}.json`), `${JSON.stringify(body, null, 2)}\n`);
}

function sse(res, payload) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function chunk(delta, finishReason = null) {
  return {
    id: "chatcmpl-p0",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: "p0-fake",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
}

function toolCallResponse(res, calls) {
  sse(res, chunk({ role: "assistant", content: "" }));
  calls.forEach((call, index) => {
    sse(
      res,
      chunk({
        tool_calls: [
          {
            index,
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          },
        ],
      }),
    );
  });
  sse(res, chunk({}, "tool_calls"));
  res.write("data: [DONE]\n\n");
  res.end();
}

function textResponse(res, text) {
  sse(res, chunk({ role: "assistant", content: "" }));
  sse(res, chunk({ content: text }));
  sse(res, chunk({}, "stop"));
  res.write("data: [DONE]\n\n");
  res.end();
}

function decide(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const assistantCount = messages.filter((message) => message.role === "assistant").length;
  const calledTools = [];
  for (const message of messages) {
    if (message.role !== "assistant" || !Array.isArray(message.tool_calls)) continue;
    for (const call of message.tool_calls) {
      const name = call?.function?.name;
      if (typeof name === "string") calledTools.push(name);
    }
  }

  const systemText = JSON.stringify(messages.find((message) => message.role === "system") ?? "");
  if (/summari[sz]ation assistant|summarize the conversation/i.test(systemText)) {
    return { kind: "text", text: "Summary: user collected sources; assistant responded." };
  }
  if (scenario === "hello") return { kind: "text", text: "Hello." };
  if (scenario === "tool-only") {
    if (assistantCount === 0) {
      return { kind: "tools", calls: [{ id: "call_read_1", name: "read", args: { path: docPath } }] };
    }
    return { kind: "text", text: "Read complete." };
  }
  if (scenario === "sources") {
    if (assistantCount === 0) {
      return { kind: "tools", calls: [{ id: "call_read_1", name: "read", args: { path: docPath } }] };
    }
    if (!calledTools.includes("bash")) {
      return {
        kind: "tools",
        calls: [
          {
            id: "call_surf_1",
            name: "bash",
            args: {
              command: `PI_SOURCES_ALLOW_LOOPBACK=1 node ${wrapperPath} read ${surfUrl} --session ${surfSession}`,
            },
          },
        ],
      };
    }
    return {
      kind: "text",
      text: [
        "我读取了本地文档与 Surf 页面。",
        "",
        `- 文档链接：[notes](${surfUrl})`,
        "- 代码链接：[pi-sources](https://github.com/jackice/pi-sources)",
        "",
        "完成。",
      ].join("\n"),
    };
  }
  if (scenario === "long") {
    if (assistantCount === 0) {
      return { kind: "tools", calls: [{ id: "call_read_big", name: "read", args: { path: docPath } }] };
    }
    return { kind: "text", text: "Long read complete." };
  }
  if (scenario === "security") {
    const paths = ["docs/ok.md", "../outside.md", ".env", "docs/link.md", "main.ts"];
    const index = Math.min(assistantCount, paths.length);
    if (index < paths.length) {
      return { kind: "tools", calls: [{ id: `call_security_${index}`, name: "read", args: { path: paths[index] } }] };
    }
    return { kind: "text", text: "Security reads complete." };
  }
  if (scenario === "parallel") {
    if (assistantCount === 0) {
      return {
        kind: "tools",
        calls: [
          { id: "call_parallel_big", name: "read", args: { path: "docs/big.md" } },
          { id: "call_parallel_small", name: "read", args: { path: "docs/small.md" } },
        ],
      };
    }
    return { kind: "text", text: "Parallel reads complete." };
  }
  if (scenario === "large-surf") {
    if (!calledTools.includes("bash")) {
      return {
        kind: "tools",
        calls: [
          {
            id: "call_large_1",
            name: "bash",
            args: {
              command: `PI_SOURCES_ALLOW_LOOPBACK=1 node ${wrapperPath} read ${surfUrl}large.html --session ${surfSession}`,
            },
          },
        ],
      };
    }
    return { kind: "text", text: "Large read complete." };
  }
  if (scenario === "locate") {
    if (!calledTools.includes("bash")) {
      return {
        kind: "tools",
        calls: [
          {
            id: "call_locate_1",
            name: "bash",
            args: {
              command: `PI_SOURCES_ALLOW_LOOPBACK=1 node ${wrapperPath} locate ${surfUrl} --session ${surfSession}`,
            },
          },
        ],
      };
    }
    return { kind: "text", text: "Locate complete." };
  }
  if (scenario === "repeat-read") {
    const last = messages.at(-1);
    if (last?.role === "user") {
      return {
        kind: "tools",
        calls: [{ id: `call_repeat_${assistantCount}`, name: "read", args: { path: "docs/ok.md" } }],
      };
    }
    return { kind: "text", text: "Read complete." };
  }
  if (scenario === "todo") {
    if (assistantCount === 0) {
      return {
        kind: "tools",
        calls: [
          {
            id: "call_todo_init",
            name: "session_todo",
            args: { action: "init", phases: [{ name: "Layout", tasks: [{ content: "Check HUD" }] }] },
          },
        ],
      };
    }
    if (!calledTools.includes("read")) {
      return { kind: "tools", calls: [{ id: "call_todo_read", name: "read", args: { path: "docs/ok.md" } }] };
    }
    return { kind: "text", text: "Todo initialized." };
  }
  if (scenario === "slow") {
    if (assistantCount === 0) {
      return { kind: "tools", calls: [{ id: "call_slow_read", name: "read", args: { path: docPath } }] };
    }
    return { kind: "text", text: "Late response.", delayMs: 30_000 };
  }
  return { kind: "text", text: `Scenario ${scenario} done.` };
}

const server = createServer((req, res) => {
  if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "not found" } }));
    return;
  }
  let raw = "";
  req.setEncoding("utf8");
  req.on("data", (chunk) => {
    raw += chunk;
  });
  req.on("end", () => {
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "invalid json" } }));
      return;
    }
    capture(body);
    if (messageLimit) {
      const size = JSON.stringify(body.messages ?? []).length;
      if (size > Number(messageLimit)) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: `request too large: ${size}` } }));
        return;
      }
    }
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    const decision = decide(body);
    if (decision.kind === "tools") {
      toolCallResponse(res, decision.calls);
      return;
    }
    if (decision.delayMs) {
      setTimeout(() => textResponse(res, decision.text), decision.delayMs);
      return;
    }
    textResponse(res, decision.text);
  });
});

server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  process.stdout.write(`P0_PROVIDER_PORT=${actualPort}\n`);
});
