import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { SourcesController } from "./pi/controller.js";
import type { HudBinding, HudRenderer } from "./pi/hud-binding.js";

/**
 * 冷启动只加载本文件；控制器、适配器、HUD 与 UI 在 TUI 会话启动时按需载入。
 * 每次 session_start 生成新 token；旧异步续段在写入前核对 token。
 */
export default function piSourcesExtension(pi: ExtensionAPI): void {
  let controller: SourcesController | undefined;
  let starting: Promise<SourcesController | undefined> | undefined;
  let hud: HudBinding | undefined;
  let commandRegistered = false;
  let generation = 0;

  // 控制器与配置按需加载：冷启动和非 TUI 模式不引入适配器与展示层。
  const loadModules = async () =>
    Promise.all([import("./pi/controller.js"), import("./pi/config.js")]);

  const createController = async (
    ctx: ExtensionContext,
    token: number,
  ): Promise<SourcesController | undefined> => {
    const [controllerModule, configModule] = await loadModules();
    if (token !== generation) return undefined;
    const loaded = configModule.loadConfig();
    const instance = new controllerModule.SourcesController(loaded.config, { agentDir: getAgentDir() });
    if (loaded.error !== undefined) instance.noteConfigError(ctx, loaded.error);
    return instance;
  };

  const registerCommand = async (
    instance: SourcesController,
    ctx: ExtensionContext,
    token: number,
  ): Promise<boolean> => {
    if (ctx.mode !== "tui" || commandRegistered) return true;
    try {
      // 仅 TUI 需要命令面板；非 TUI 不注册也不加载展示模块。
      const commandModule = await import("./ui/command.js");
      if (token !== generation) return false;
      commandModule.registerSourcesCommand(pi, instance);
      commandRegistered = true;
      return true;
    } catch {
      instance.noteConfigError(ctx, "/sources 面板不可用：缺少展示依赖；采集与 HUD 仍可使用。");
      return true;
    }
  };

  const attachHud = async (
    ctx: ExtensionContext,
    instance: SourcesController,
    token: number,
    key: string,
  ): Promise<HudBinding | undefined> => {
    let local: HudBinding | undefined;
    try {
      // HUD 绑定与着色仅在 TUI 载入；加载失败只禁用本次挂载的 HUD。
      const bindingModule = await import("./pi/hud-binding.js");
      if (token !== generation) return undefined;
      let renderer: HudRenderer | undefined;
      try {
        renderer = (await import("./ui/hud.js")).renderSourcesHud;
      } catch {
        renderer = undefined;
      }
      if (token !== generation) return undefined;
      local = bindingModule.createHudBinding(ctx.ui, key, renderer);
      const previous = hud;
      hud = local;
      instance.attachHud(local);
      previous?.clear();
      previous?.dispose();
      return local;
    } catch {
      local?.dispose();
      if (hud === local) hud = undefined;
      return undefined;
    }
  };

  const startSession = async (
    ctx: ExtensionContext,
    token: number,
  ): Promise<SourcesController | undefined> => {
    let instance = controller;
    if (!instance) {
      instance = await createController(ctx, token);
      if (!instance || token !== generation) return undefined;
      controller = instance;
    }
    if (!(await registerCommand(instance, ctx, token))) return undefined;
    let binding: HudBinding | undefined;
    if (ctx.mode === "tui") {
      const { HUD_KEY } = await import("./pi/controller.js");
      if (token !== generation) return undefined;
      binding = await attachHud(ctx, instance, token, HUD_KEY);
      if (token !== generation) {
        binding?.dispose();
        if (hud === binding) hud = undefined;
        instance.detachHud(binding);
        return undefined;
      }
    }
    await instance.onSessionStart(ctx);
    if (token !== generation) {
      if (hud === binding) hud = undefined;
      instance.detachHud(binding);
      return undefined;
    }
    return instance;
  };

  const ensureActive = async (ctx: ExtensionContext): Promise<SourcesController | undefined> => {
    if (starting) return starting;
    if (controller?.isReady()) return controller;
    if (controller) return undefined;
    const token = generation;
    const task = (async () => {
      const instance = await createController(ctx, token);
      if (!instance || token !== generation) return undefined;
      controller = instance;
      if (!(await registerCommand(instance, ctx, token))) return undefined;
      await instance.onSessionStart(ctx);
      return token === generation ? instance : undefined;
    })();
    starting = task;
    try {
      return await task;
    } finally {
      if (starting === task) starting = undefined;
    }
  };

  pi.on("session_start", async (_event, ctx) => {
    const token = ++generation;
    if (ctx.mode !== "tui") {
      // 非 TUI 保持首个相关事件按需初始化，避免 print/JSON/RPC 冷启动多加载适配器。
      if (controller) {
        const instance = controller;
        const task = instance.onSessionStart(ctx).then(() => instance);
        starting = task;
        try {
          await task;
        } finally {
          if (starting === task) starting = undefined;
        }
      }
      return;
    }
    const task = startSession(ctx, token);
    starting = task;
    const instance = await task;
    if (starting === task) starting = undefined;
    if (!instance || token !== generation) return;
    controller = instance;
  });

  pi.on("session_shutdown", () => {
    generation += 1;
    const active = controller;
    active?.onSessionShutdown();
    const binding = hud;
    hud = undefined;
    binding?.dispose();
    starting = undefined;
  });

  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "read" && event.toolName !== "bash") return;
    const active = await ensureActive(ctx);
    await active?.onToolCallAsync(event, ctx);
  });

  pi.on("tool_result", async (event, ctx) => {
    if (event.toolName !== "read" && event.toolName !== "bash") return;
    const active = await ensureActive(ctx);
    return active?.onToolResultAsync(event, ctx);
  });

  pi.on("turn_end", async (event, ctx) => {
    if (!controller) {
      const text = event.message && "content" in event.message ? JSON.stringify(event.message.content) : "";
      if (event.toolResults.length === 0 && !text.includes("](")) return;
    }
    const active = await ensureActive(ctx);
    if (!active) return;
    await active.onTurnEnd(event, ctx);
  });

  pi.on("session_tree", async (_event, ctx) => {
    const active = await ensureActive(ctx);
    await active?.onSessionTree(ctx);
  });

  pi.on("session_compact", async (_event, ctx) => {
    const active = await ensureActive(ctx);
    await active?.refresh(ctx);
  });
}
