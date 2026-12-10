import { describe, expect, it } from "vitest";
import { displayWidth } from "@jackice/pi-ui";

import { renderSourcesHud } from "../../src/ui/hud.js";
import type { HudRenderModel } from "../../src/ui/hud-layout.js";

const model: HudRenderModel = { total: 2, accessed: 2, cited: 0, icons: true };

const ESC = String.fromCharCode(27);
const ansiForeground = (code: number): string => `${ESC}[${code}m`;

function ansiTheme() {
  const tokens: Record<string, number> = { text: 37, muted: 90, accent: 36 };
  return {
    fg(token: string, text: string): string {
      const code = tokens[token];
      return `${ansiForeground(code ?? 39)}${text}\x1b[39m`;
    },
    bold: (text: string) => text,
  };
}

function stripAnsi(text: string): string {
  return text.replace(new RegExp(`${ESC}\\[[0-9;]*m`, "gu"), "");
}

describe("HUD 着色", () => {
  it("V01: 只有一个书本图标，分层使用前景色", () => {
    const [line] = renderSourcesHud(model, 35, ansiTheme());
    expect(line).toBeDefined();
    expect(stripAnsi(line ?? "")).toBe("\u{F02D} Sources 2 │ 2 accessed · 0 linked");
    expect(line).toContain(`${ansiForeground(36)}\u{F02D} \x1b[39m`);
    expect(line).toContain(`${ansiForeground(37)}Sources 2\x1b[39m`);
    expect(line).toContain(`${ansiForeground(90)} │ \x1b[39m`);
    expect(line).toContain(`${ansiForeground(90)}2 accessed · 0 linked\x1b[39m`);
  });

  it("V06: 无背景控制序列，宽度不超预算", () => {
    for (const width of [80, 60, 35, 34, 23, 22, 11, 10, 3]) {
      for (const icons of [true, false]) {
        const [line] = renderSourcesHud({ ...model, icons }, width, ansiTheme());
        if (line === undefined) continue;
        expect(line).not.toMatch(new RegExp(`${ESC}\\[(?:4[0-7]|10[0-7]|48)(?:;|m)`));
        expect(displayWidth(line)).toBeLessThanOrEqual(width);
        expect(stripAnsi(line).trimEnd()).toBe(stripAnsi(line));
      }
    }
  });

  it("V06: 主题 token 缺失时降级为普通文字且宽度不变", () => {
    const partial = {
      fg(token: string, text: string): string {
        if (token === "accent") throw new Error("missing token");
        return text;
      },
      bold: (text: string) => text,
    };
    const [plainLine] = renderSourcesHud(model, 35, { fg: (_token, text) => text, bold: (text) => text });
    const [line] = renderSourcesHud(model, 35, partial);
    expect(line).toBe(plainLine);
    expect(displayWidth(line ?? "")).toBe(35);
  });

  it("V05: ASCII 模式不输出 PUA 且仍可读", () => {
    const [line] = renderSourcesHud({ ...model, icons: false }, 33, ansiTheme());
    expect(stripAnsi(line ?? "")).toBe("Sources 2 | 2 accessed / 0 linked");
    expect(line).not.toMatch(/[\u{E000}-\u{F8FF}]/u);
  });

  it("V04: 欠宽返回 0 行", () => {
    expect(renderSourcesHud(model, 2, ansiTheme())).toEqual([]);
    expect(renderSourcesHud(model, Number.NaN, ansiTheme())).toEqual([]);
    expect(renderSourcesHud({ ...model, icons: false }, 2, ansiTheme())).toEqual([]);
  });
});
