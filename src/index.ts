import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { SourcesController } from "./pi/controller.js";

/**
 * 冷启动只加载本文件；控制器、适配器与 UI 在首个相关事件或 TUI 会话启动时按需载入。
 */
export default function piSourcesExtension(pi: ExtensionAPI): void {
  let controller: SourcesController | undefined;
  let loading: Promise<SourcesController> | undefined;

  const ensureController = async (ctx: ExtensionContext): Promise<SourcesController> => {
    if (controller) return controller;
    loading ??= (async () => {
      const [{ SourcesController: Controller }, { loadConfig }] = await Promise.all([
        import("./pi/controller.js"),
        import("./pi/config.js"),
      ]);
      const loaded = loadConfig();
      const instance = new Controller(loaded.config);
      await instance.onSessionStart(ctx);
      if (loaded.error !== undefined) instance.noteConfigError(ctx, loaded.error);
      if (ctx.mode === "tui") {
        try {
          const commandModule = await import("./ui/command.js");
          commandModule.registerSourcesCommand(pi, instance);
        } catch {
          instance.noteConfigError(ctx, "/sources 面板不可用：缺少展示依赖；采集与 HUD 仍可使用。");
        }
      }
      controller = instance;
      return instance;
    })();
    return loading;
  };

  pi.on("session_start", async (_event, ctx) => {
    if (ctx.mode === "tui") {
      await ensureController(ctx);
      return;
    }
    if (controller) await controller.onSessionStart(ctx);
  });

  pi.on("session_shutdown", (_event, ctx) => {
    controller?.onSessionShutdown(ctx);
  });

  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "read" && event.toolName !== "bash") return;
    const active = await ensureController(ctx);
    active.onToolCall(event, ctx);
  });

  pi.on("tool_result", async (event, ctx) => {
    if (event.toolName !== "read" && event.toolName !== "bash") return;
    const active = await ensureController(ctx);
    return active.onToolResult(event);
  });

  pi.on("turn_end", async (event, ctx) => {
    if (!controller) {
      const text = event.message && "content" in event.message ? JSON.stringify(event.message.content) : "";
      if (event.toolResults.length === 0 && !text.includes("](")) return;
    }
    const active = await ensureController(ctx);
    await active.onTurnEnd(event, ctx);
  });

  pi.on("session_tree", async (_event, ctx) => {
    if (controller) await controller.refresh(ctx);
  });

  pi.on("session_compact", async (_event, ctx) => {
    if (controller) await controller.refresh(ctx);
  });
}
