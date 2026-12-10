import { describe, expect, it } from "vitest";
import { displayWidth } from "@jackice/pi-ui";

import {
  BOOK_GLYPH,
  contentBudget,
  layoutHud,
  renderPlainHud,
  type HudRenderModel,
} from "../../src/ui/hud-layout.js";

const model: HudRenderModel = { total: 2, accessed: 2, cited: 0, icons: true };

function plain(segments: readonly { text: string }[] | undefined): string {
  return segments?.map((segment) => segment.text).join("") ?? "";
}

describe("HUD 纯布局", () => {
  it("V01: 完整布局的固定文字与色调", () => {
    const segments = layoutHud(model, 35, displayWidth);
    expect(plain(segments)).toBe(`${BOOK_GLYPH} Sources 2 │ 2 accessed · 0 linked`);
    expect(segments).toEqual([
      { text: `${BOOK_GLYPH} `, tone: "accent" },
      { text: "Sources 2", tone: "text" },
      { text: " │ ", tone: "muted" },
      { text: "2 accessed · 0 linked", tone: "muted" },
    ]);
  });

  it("V03: 每个候选阈值 ±1 精确切换", () => {
    expect(plain(layoutHud(model, 35, displayWidth))).toBe(
      `${BOOK_GLYPH} Sources 2 │ 2 accessed · 0 linked`,
    );
    expect(plain(layoutHud(model, 34, displayWidth))).toBe(`${BOOK_GLYPH} Sources 2 │ A:2 · L:0`);
    expect(plain(layoutHud(model, 23, displayWidth))).toBe(`${BOOK_GLYPH} Sources 2 │ A:2 · L:0`);
    expect(plain(layoutHud(model, 22, displayWidth))).toBe(`${BOOK_GLYPH} Sources 2`);
    expect(plain(layoutHud(model, 11, displayWidth))).toBe(`${BOOK_GLYPH} Sources 2`);
    expect(plain(layoutHud(model, 10, displayWidth))).toBe("Sources 2");
    expect(plain(layoutHud(model, 3, displayWidth))).toBe("S:2");
    expect(layoutHud(model, 2, displayWidth)).toBeUndefined();
  });

  it("V05: 关闭图标后使用 ASCII 并跳过纯图标层", () => {
    const ascii: HudRenderModel = { ...model, icons: false };
    expect(plain(layoutHud(ascii, 33, displayWidth))).toBe("Sources 2 | 2 accessed / 0 linked");
    expect(plain(layoutHud(ascii, 32, displayWidth))).toBe("Sources 2 | A:2 / L:0");
    expect(plain(layoutHud(ascii, 21, displayWidth))).toBe("Sources 2 | A:2 / L:0");
    expect(plain(layoutHud(ascii, 20, displayWidth))).toBe("Sources 2");
    expect(plain(layoutHud(ascii, 10, displayWidth))).toBe("Sources 2");
    expect(plain(layoutHud(ascii, 3, displayWidth))).toBe("S:2");
    expect(layoutHud(ascii, 2, displayWidth)).toBeUndefined();
    for (const width of [40, 21, 10, 3]) {
      expect(plain(layoutHud(ascii, width, displayWidth))).not.toMatch(/[\u{E000}-\u{F8FF}]/u);
    }
  });

  it("V02: 唯一来源数不按类别求和，零值保留", () => {
    expect(plain(layoutHud({ total: 12, accessed: 8, cited: 4, icons: true }, 80, displayWidth))).toBe(
      `${BOOK_GLYPH} Sources 12 │ 8 accessed · 4 linked`,
    );
    expect(plain(layoutHud({ total: 2, accessed: 2, cited: 2, icons: true }, 80, displayWidth))).toBe(
      `${BOOK_GLYPH} Sources 2 │ 2 accessed · 2 linked`,
    );
    expect(plain(layoutHud({ total: 1, accessed: 0, cited: 0, icons: true }, 80, displayWidth))).toBe(
      `${BOOK_GLYPH} Sources 1 │ 0 accessed · 0 linked`,
    );
  });

  it("V02: 位数变化重新度量整串", () => {
    expect(plain(layoutHud({ total: 9, accessed: 9, cited: 9, icons: true }, 34, displayWidth))).toBe(
      `${BOOK_GLYPH} Sources 9 │ A:9 · L:9`,
    );
    expect(plain(layoutHud({ total: 10, accessed: 10, cited: 10, icons: true }, 34, displayWidth))).toBe(
      `${BOOK_GLYPH} Sources 10 │ A:10 · L:10`,
    );
    expect(plain(layoutHud({ total: 100, accessed: 100, cited: 100, icons: false }, 38, displayWidth))).toBe(
      "Sources 100 | A:100 / L:100",
    );
  });

  it("V04: 非法宽度与计数不抛异常", () => {
    for (const width of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 0.5]) {
      expect(layoutHud(model, width, displayWidth)).toBeUndefined();
    }
    for (const width of [1, 2, 3, 4, 5, 13, 25, 37, 160]) {
      expect(() => layoutHud(model, width, displayWidth)).not.toThrow();
      expect(() => layoutHud({ total: Number.NaN, accessed: -1, cited: Number.POSITIVE_INFINITY, icons: true }, width, displayWidth)).not.toThrow();
    }
    expect(plain(layoutHud({ total: Number.NaN, accessed: -1, cited: 2.9, icons: true }, 80, displayWidth))).toBe(
      `${BOOK_GLYPH} Sources 0 │ 0 accessed · 2 linked`,
    );
  });

  it("内容预算与旧 Text 视觉行为一致", () => {
    expect(contentBudget(0)).toBeUndefined();
    expect(contentBudget(Number.NaN)).toBeUndefined();
    expect(contentBudget(1)).toEqual({ pad: 0, content: 1 });
    expect(contentBudget(2)).toEqual({ pad: 0, content: 2 });
    expect(contentBudget(3)).toEqual({ pad: 1, content: 1 });
    expect(contentBudget(5)).toEqual({ pad: 1, content: 3 });
    expect(contentBudget(37)).toEqual({ pad: 1, content: 35 });
    expect(contentBudget(25.9)).toEqual({ pad: 1, content: 23 });
  });

  it("纯 ASCII 降级布局无 PUA、无 ANSI", () => {
    expect(renderPlainHud(model, 33)).toEqual(["Sources 2 | 2 accessed / 0 linked"]);
    expect(renderPlainHud(model, 3)).toEqual(["S:2"]);
    expect(renderPlainHud(model, 2)).toEqual([]);
    for (const line of renderPlainHud({ ...model, total: 12, accessed: 8, cited: 4 }, 80)) {
      expect(line).not.toMatch(/[\u{E000}-\u{F8FF}]/u);
      expect(line.includes(String.fromCharCode(27))).toBe(false);
    }
  });
});
