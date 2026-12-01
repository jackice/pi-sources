// P0 离线 provider 注册：把本地脚本服务器接入 Pi 的公开 provider 入口。
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const port = Number(process.env.P0_PROVIDER_PORT);
const contextWindow = Number(process.env.P0_CONTEXT_WINDOW ?? 16000);

if (!Number.isFinite(port) || port <= 0) {
  throw new Error("P0_PROVIDER_PORT is required");
}

export default function (pi: ExtensionAPI): void {
  pi.registerProvider("p0", {
    name: "P0 Fake",
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: "p0-offline",
    api: "openai-completions",
    models: [
      {
        type: "chat",
        id: "fake",
        name: "P0 Fake",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow,
        maxTokens: 2048,
      },
    ],
  });
}
