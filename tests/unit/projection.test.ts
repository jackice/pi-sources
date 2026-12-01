import { describe, expect, it } from "vitest";

import { projectBranch, type ProjectionEntry } from "../../src/core/projection.js";
import { SOURCE_NAMESPACE } from "../../src/core/types.js";

function messageEntry(
  id: string,
  parentId: string | null,
  message: Record<string, unknown>,
): ProjectionEntry {
  return { type: "message", id, parentId, message };
}

function toolResult(
  id: string,
  parentId: string | null,
  uri: string,
  evidence: "accessed" | "discovered" | "cited" = "accessed",
  version = 1,
  kind: "document" | "web" = "document",
): ProjectionEntry {
  return messageEntry(id, parentId, {
    role: "toolResult",
    toolName: "read",
    isError: false,
    content: [{ type: "text", text: "body" }],
    details: {
      [SOURCE_NAMESPACE]: {
        version,
        observations: [{ kind, uri, evidence, adapter: "document" }],
      },
    },
  });
}

function assistant(id: string, parentId: string | null, text: string): ProjectionEntry {
  return messageEntry(id, parentId, {
    role: "assistant",
    content: [{ type: "text", text }],
  });
}

describe("分支投影", () => {
  it("A10: 空会话无来源", () => {
    const result = projectBranch([], undefined, { leafId: null, allowPrivateHosts: true });
    expect(result.state.records.size).toBe(0);
    expect(result.mode).toBe("rebuild");
  });

  it("投影只处理持久化 envelope，助手链接由控制器懒加载解析", () => {
    const entries = [
      toolResult("e1", null, "https://example.com/doc", "accessed", 1, "web"),
      assistant("e2", "e1", "See [the doc](https://example.com/doc)."),
    ];
    const result = projectBranch(entries, undefined, { leafId: "e2", allowPrivateHosts: true });
    expect(result.state.records.size).toBe(1);
    const record = [...result.state.records.values()][0];
    expect(record?.evidence.has("accessed")).toBe(true);
    expect(record?.evidence.has("cited")).toBe(false);
  });

  it("未知 envelope 版本被跳过并计数", () => {
    const entries = [toolResult("e1", null, "file:///tmp/a.md", "accessed", 2)];
    const result = projectBranch(entries, undefined, { leafId: "e1" });
    expect(result.state.records.size).toBe(0);
    expect(result.state.unknownEnvelopeVersions).toBe(1);
  });

  it("A13: 分支互不泄漏，共享祖先保留", () => {
    const entries = [
      toolResult("root", null, "file:///tmp/root.md"),
      toolResult("a1", "root", "file:///tmp/a.md"),
      toolResult("b1", "root", "file:///tmp/b.md"),
    ];
    const branchA = projectBranch(entries, undefined, { leafId: "a1" });
    const branchB = projectBranch(entries, undefined, { leafId: "b1" });
    expect([...branchA.state.records.values()].map((record) => record.uri)).toEqual([
      "file:///tmp/root.md",
      "file:///tmp/a.md",
    ]);
    expect([...branchB.state.records.values()].map((record) => record.uri)).toEqual([
      "file:///tmp/root.md",
      "file:///tmp/b.md",
    ]);
  });

  it("增量投影只处理新增祖先链", () => {
    const entries = [
      toolResult("e1", null, "file:///tmp/a.md"),
      toolResult("e2", "e1", "file:///tmp/b.md"),
    ];
    const first = projectBranch(entries, undefined, { leafId: "e1" });
    const second = projectBranch(entries, first.state, {
      leafId: "e2",
      lastProjectedEntryId: "e1",
    });
    expect(second.mode).toBe("incremental");
    expect(second.projectedEntryIds).toEqual(["e2"]);
    expect(second.state.records.size).toBe(2);
    expect(second.state.records.get([...second.state.records.keys()][0] ?? "")?.firstEntryId).toBe("e1");
  });

  it("上次 leaf 不在链上时完整重建", () => {
    const entries = [
      toolResult("a1", null, "file:///tmp/a.md"),
      toolResult("b1", "a1", "file:///tmp/b.md"),
    ];
    const previous = projectBranch(entries, undefined, { leafId: "a1" }).state;
    const result = projectBranch(entries, previous, {
      leafId: "b1",
      lastProjectedEntryId: "missing",
    });
    expect(result.mode).toBe("rebuild");
    expect(result.state.records.size).toBe(2);
  });
});
