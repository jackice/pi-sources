import { displayWidth, fromPiTheme } from "@jackice/pi-ui";

import { layoutHud, type HudRenderModel, type HudTheme } from "./hud-layout.js";

/** 只把纯布局结果接到 pi-ui 的主题代理上；仅在 TUI 载入。 */
export function renderSourcesHud(
  model: HudRenderModel,
  contentWidth: number,
  theme: HudTheme,
): readonly string[] {
  const segments = layoutHud(model, contentWidth, displayWidth);
  if (!segments) return [];
  const uiTheme = fromPiTheme(theme);
  return [
    segments
      .map((segment) => (segment.tone === "plain" ? segment.text : uiTheme.fg(segment.tone, segment.text)))
      .join(""),
  ];
}
