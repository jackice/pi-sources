import { describe, expect, it } from "vitest";

import { extractAssistantLinks } from "../../src/adapters/assistant.js";

describe("助手正文引用", () => {
  it("A27: 显式 Markdown 链接产生 cited，locator 来自锚点", () => {
    const links = extractAssistantLinks([
      { type: "text", text: "See [doc](https://example.com/doc#section-1) and [repo](https://github.com/a/b)." },
    ]);
    expect(links).toEqual([
      {
        kind: "web",
        uri: "https://example.com/doc",
        evidence: "cited",
        adapter: "assistant",
        title: "doc",
        locator: "section-1",
      },
      { kind: "github", uri: "https://github.com/a/b", evidence: "cited", adapter: "assistant", title: "repo" },
    ]);
  });

  it("支持引用式链接，忽略代码块、行内代码、HTML 与图片", () => {
    const text = [
      "```md",
      "[fenced](https://example.com/fenced)",
      "```",
      "`[inline](https://example.com/inline)`",
      "<a href=\"https://example.com/html\">html</a>",
      "![img](https://example.com/image.png)",
      "[real][id]",
      "",
      "[id]: https://example.com/real",
    ].join("\n");
    expect(extractAssistantLinks([{ type: "text", text }]).map((link) => link.uri)).toEqual([
      "https://example.com/real",
    ]);
  });

  it("A28: 非 text block（思考/工具）不扫描", () => {
    expect(
      extractAssistantLinks([
        { type: "thinking", thinking: "[x](https://example.com/thinking)" },
        { type: "toolCall", name: "x", arguments: { url: "https://example.com/tool" } },
      ]),
    ).toEqual([]);
  });

  it("超长消息按每消息上限截断", () => {
    const text = Array.from({ length: 100 }, (_, index) => `[s${index}](https://example.com/${index})`).join(" ");
    expect(extractAssistantLinks([{ type: "text", text }])).toHaveLength(64);
  });
});
