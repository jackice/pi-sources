import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { displayWidth } from "@jackice/pi-ui";

import { emptySourcesState, type SourceRecord, type SourcesState } from "../../src/core/types.js";
import { FILTERS, filterSources, renderPanel, SourcesPanel } from "../../src/ui/view.js";
import { isOpenableUri, localOpenTarget } from "../../src/ui/actions.js";

function record(overrides: Partial<SourceRecord> & { id: string }): SourceRecord {
  return {
    id: overrides.id,
    kind: overrides.kind ?? "web",
    uri: overrides.uri ?? "https://example.com/a",
    evidence: overrides.evidence ?? new Set(["accessed"]),
    firstEntryId: overrides.firstEntryId ?? "e1",
    lastEntryId: overrides.lastEntryId ?? "e1",
    locators: overrides.locators ?? [],
    observationCount: overrides.observationCount ?? 1,
    ...(overrides.title === undefined ? {} : { title: overrides.title }),
    ...(overrides.revision === undefined ? {} : { revision: overrides.revision }),
  };
}

function state(records: SourceRecord[]): SourcesState {
  return { ...emptySourcesState(), records: new Map(records.map((item) => [item.id, item])) };
}

const malicious = record({
  id: "m",
  title: "\u001b[31mred\u001b]0;evil\u0007 中文 😀",
  uri: "https://example.com/\u001b[2J",
});

describe("A33/A35/A37: 面板渲染", () => {
  it("所有宽度下每行不越界且不注入控制序列", () => {
    const controls = state([malicious, record({ id: "b", kind: "github", uri: "https://github.com/a/b", evidence: new Set(["cited"]) })]);
    for (const width of [0, 1, 2, 20, 40, 80, 120]) {
      const lines = renderPanel({
        records: [...controls.records.values()],
        state: controls,
        width,
        filter: "all",
        query: "",
        selected: 0,
        page: 0,
      });
      for (const line of lines) {
        expect(displayWidth(line)).toBeLessThanOrEqual(width);
        expect(line).not.toContain("\u001b]");
        expect(line).not.toContain("\u001b[2J");
      }
    }
  });

  it("本地文档行显示文件名而不是完整 URI", () => {
    const doc = record({ id: "d", kind: "document", uri: "file:///Users/me/docs/reference.md" });
    const lines = renderPanel({
      records: [doc],
      state: state([doc]),
      width: 80,
      filter: "all",
      query: "",
      selected: 0,
      page: 0,
    });
    expect(lines.some((line) => line.includes("reference.md") && !line.includes("file:///"))).toBe(true);
  });

  it("来源状态右对齐到内容右边框", () => {
    const lines = renderPanel({
      records: [record({ id: "a", title: "short" })],
      state: state([record({ id: "a", title: "short" })]),
      width: 80,
      filter: "all",
      query: "",
      selected: 0,
      page: 0,
    });
    const row = lines.find((line) => line.includes("short"));
    expect(row?.endsWith("Accessed│")).toBe(true);
  });

  it("顶部边框与内容右边框对齐", () => {
    const lines = renderPanel({
      records: [record({ id: "a" })],
      state: state([record({ id: "a" })]),
      width: 80,
      filter: "all",
      query: "",
      selected: 0,
      page: 0,
    });
    expect(lines[0]?.endsWith("╮")).toBe(true);
    expect(displayWidth(lines[0] ?? "")).toBe(80);
  });

  it("空态、无匹配、限额提示", () => {
    const empty = renderPanel({
      records: [],
      state: emptySourcesState(),
      width: 60,
      filter: "all",
      query: "",
      selected: 0,
      page: 0,
    });
    expect(empty.join("\n")).toContain("No sources yet.");

    const limited: SourcesState = {
      ...state([record({ id: "a" })]),
      skippedObservations: 2,
      omittedObservations: 1,
    };
    const lines = renderPanel({
      records: [],
      state: limited,
      width: 80,
      filter: "accessed",
      query: "codex",
      selected: 0,
      page: 0,
    });
    const text = lines.join("\n");
    expect(text).toContain("No matches.");
    expect(text).toContain("Limit reached: 2 skipped, 1 omitted");
  });

  it("A38: 只允许 http(s)/file 交给平台打开器", () => {
    expect(isOpenableUri("https://example.com")).toBe(true);
    expect(isOpenableUri("file:///tmp/a.md")).toBe(true);
    expect(isOpenableUri("javascript:alert(1)")).toBe(false);
    expect(isOpenableUri("ssh://example.com")).toBe(false);
    expect(isOpenableUri("not a url")).toBe(false);
  });

  it("A38: 打开本地文件前重新校验工作区", () => {
    const root = mkdtempSync(join(tmpdir(), "pi-sources-open-"));
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "docs", "a.md"), "# a\n");
    const ok = localOpenTarget(pathToFileURL(join(root, "docs", "a.md")).href, root);
    expect(ok.ok).toBe(true);
    const outside = localOpenTarget(pathToFileURL(join(tmpdir(), "nope.md")).href, root);
    expect(outside.ok).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });

  it("copy/open 成功不增加状态行，失败才提示", async () => {
    let copyOk = false;
    const failures = new SourcesPanel({
      state: state([record({ id: "a", title: "a" })]),
      handlers: {
        onOpen: async () => ({ ok: false, reason: "unsupported_platform" }),
        onCopy: async () => (copyOk ? { ok: true } : { ok: false, reason: "clipboard_unavailable" }),
      },
      matchesKey: (data, action) =>
        (action === "tui.select.confirm" && data === "\r") || action === "tui.select.none",
      done: () => {},
      requestRender: () => {},
    });
    failures.handleInput("y");
    await Promise.resolve();
    expect(failures.render(80).join("\n")).toContain("Copy failed: clipboard_unavailable");
    copyOk = true;
    failures.handleInput("y");
    await Promise.resolve();
    expect(failures.render(80).join("\n")).not.toContain("URL copied");
  });

  it("过滤与搜索大小写不敏感", () => {
    const records = [
      record({ id: "a", title: "Codex docs", evidence: new Set(["accessed"]) }),
      record({ id: "b", uri: "https://github.com/openai/codex", kind: "github", evidence: new Set(["cited"]) }),
      record({ id: "c", evidence: new Set(["discovered"]) }),
    ];
    expect(filterSources(records, "accessed", "").map((item) => item.id)).toEqual(["a"]);
    expect(filterSources(records, "cited", "").map((item) => item.id)).toEqual(["b"]);
    expect(filterSources(records, "all", "CODEX").map((item) => item.id)).toEqual(["a", "b"]);
    expect(FILTERS).toEqual(["all", "attached", "accessed", "cited", "discovered"]);
  });

  it("键盘：Tab 切过滤、/ 搜索、Enter 打开、Esc 先退出搜索再关闭", async () => {
    const records = [
      record({ id: "a", title: "Alpha", evidence: new Set(["accessed"]) }),
      record({ id: "b", title: "Beta", evidence: new Set(["cited"]) }),
    ];
    let closed = false;
    const opened: string[] = [];
    const panel = new SourcesPanel({
      state: state(records),
      handlers: {
        onOpen: async (record) => {
          opened.push(record.id);
          return { ok: true };
        },
        onCopy: async () => ({ ok: true }),
      },
      matchesKey: (data, action) => {
        const table: Record<string, string[]> = {
          "tui.input.tab": ["\t"],
          "tui.select.cancel": ["\u001b"],
          "tui.select.down": ["\u001b[B"],
          "tui.select.confirm": ["\r"],
        };
        return table[action]?.includes(data) ?? false;
      },
      done: () => {
        closed = true;
      },
      requestRender: () => {},
    });
    expect(panel.render(80).join("\n")).toContain("[All]");
    panel.handleInput("\t");
    expect(panel.render(80).join("\n")).toContain("[Attached]");
    panel.handleInput("\t");
    expect(panel.render(80).join("\n")).toContain("[Accessed]");
    panel.handleInput("/");
    panel.handleInput("a");
    expect(panel.render(80).join("\n")).toContain("Search: a");
    panel.handleInput("\u001b");
    expect(closed).toBe(false);
    panel.handleInput("/");
    panel.handleInput("\r");
    await Promise.resolve();
    expect(opened).toEqual(["a"]);
    panel.handleInput("\u001b");
    expect(closed).toBe(true);
  });
});
