import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Keybinding } from "@earendil-works/pi-tui";
import { fromPiTheme } from "@jackice/pi-ui";

import type { SourcesController } from "../pi/controller.js";
import { copyText, localOpenTarget, openUri } from "./actions.js";
import { SourcesPanel } from "./view.js";

const USAGE = "用法：/sources [status|help]";

export function statusText(controller: SourcesController): string {
  const state = controller.getState();
  const counts = controller.getCounts();
  const adapters = controller.config.adapters;
  return [
    `Sources: ${counts.total} unique`,
    `Attached: ${counts.attached}`,
    `Accessed: ${counts.accessed} · Linked: ${counts.cited} · Discovered: ${counts.discovered}`,
    `Adapters: ${[adapters.surf ? "surf" : "", adapters.document ? "document" : ""].filter(Boolean).join(",") || "none"}`,
    "Coverage: Surf wrapper + local Markdown; web search and GitHub tools are unsupported on Pi.",
    `Limits: ${state.skippedObservations} skipped · ${state.omittedObservations} omitted · ${state.rejectedObservations} rejected`,
    `Envelopes: ${state.unknownEnvelopeVersions} unknown · ${state.truncatedInputs} truncated`,
    `Diagnostics: ${controller.diagnostics.invalidDetails} invalid details · ${controller.diagnostics.duplicateNamespace} duplicate namespace · ${controller.diagnostics.adapterErrors} adapter errors`,
  ].join("\n");
}

export function registerSourcesCommand(pi: ExtensionAPI, controller: SourcesController): void {
  pi.registerCommand("sources", {
    description: "Show sources collected in this session",
    handler: async (args, ctx: ExtensionCommandContext) => {
      const trimmed = args.trim();
      if (trimmed === "help") {
        ctx.ui.notify(USAGE, "info");
        return;
      }
      if (trimmed === "status") {
        ctx.ui.notify(statusText(controller), "info");
        return;
      }
      if (trimmed.length > 0) {
        ctx.ui.notify(USAGE, "warning");
        return;
      }
      if (ctx.mode !== "tui") {
        ctx.ui.notify("/sources 面板仅在 TUI 模式可用。", "warning");
        return;
      }
      await ctx.ui.custom<void>((tui, theme, keybindings, done) => {
        const paint = fromPiTheme(theme);
        return new SourcesPanel({
          state: controller.getState(),
          handlers: {
            onOpen: async (record) => {
              if (record.kind === "image" || record.kind === "video" || record.uri.startsWith("attachment:")) {
                return { ok: false, reason: "attachment_detail_only" };
              }
              if (record.localAttachment) {
                const target = await controller.localAttachmentOpenTarget(record);
                return target.ok ? openUri(target.uri) : { ok: false, reason: target.reason };
              }
              let protocol: string;
              try {
                protocol = new URL(record.uri).protocol;
              } catch {
                return { ok: false, reason: "invalid_uri" };
              }
              if (protocol !== "file:") return openUri(record.uri);
              const target = localOpenTarget(record.uri, ctx.cwd);
              if (!target.ok) return { ok: false, reason: target.reason };
              return openUri(target.uri);
            },
            onCopy: async (record) => copyText(record.uri),
          },
          paint: (text) => paint.fg("accent", text),
          matchesKey: (data, action) => keybindings.matches(data, action as Keybinding),
          done,
          requestRender: () => tui.requestRender(),
        });
      }, { overlay: true });
    },
  });
}
