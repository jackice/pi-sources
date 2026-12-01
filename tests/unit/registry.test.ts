import { describe, expect, it } from "vitest";

import { applyObservation } from "../../src/core/registry.js";
import { emptySourcesState, sourceId, type SourceObservationV1 } from "../../src/core/types.js";

function observation(uri: string, evidence: SourceObservationV1["evidence"], locator?: string): SourceObservationV1 {
  return {
    kind: "web",
    uri,
    evidence,
    adapter: "test",
    ...(locator === undefined ? {} : { locator }),
  };
}

describe("来源 reducer", () => {
  it("A07: 同一来源不同 locator 合并，locator 去重且有上限", () => {
    let state = emptySourcesState();
    state = applyObservation(state, observation("https://example.com/a", "accessed", "line:1"), { entryId: "e1" });
    state = applyObservation(state, observation("https://example.com/a", "accessed", "line:1"), { entryId: "e2" });
    state = applyObservation(state, observation("https://example.com/a", "accessed", "line:2"), { entryId: "e3" });
    expect(state.records.size).toBe(1);
    const record = [...state.records.values()][0];
    expect(record?.locators).toEqual(["line:1", "line:2"]);
    expect(record?.observationCount).toBe(3);
    expect(record?.firstEntryId).toBe("e1");
    expect(record?.lastEntryId).toBe("e3");
  });

  it("A08: 乱序 evidence 取并集，未访问引用不伪造访问", () => {
    let state = emptySourcesState();
    state = applyObservation(state, observation("https://example.com/a", "cited"), { entryId: "e1" });
    state = applyObservation(state, observation("https://example.com/a", "discovered"), { entryId: "e2" });
    state = applyObservation(state, observation("https://example.com/a", "accessed"), { entryId: "e3" });
    const record = [...state.records.values()][0];
    expect(record?.evidence.has("cited")).toBe(true);
    expect(record?.evidence.has("discovered")).toBe(true);
    expect(record?.evidence.has("accessed")).toBe(true);

    let citedOnly = emptySourcesState();
    citedOnly = applyObservation(citedOnly, observation("https://example.com/b", "cited"), { entryId: "e1" });
    expect([...citedOnly.records.values()][0]?.evidence.has("accessed")).toBe(false);
  });

  it("A09: 上限 2 时保留 X/Y，X 仍可更新，跳过的 observation 计数为 2", () => {
    let state = emptySourcesState();
    const x = "https://example.com/x";
    const y = "https://example.com/y";
    const z = "https://example.com/z";
    state = applyObservation(state, observation(x, "accessed"), { entryId: "e1", maxSources: 2 });
    state = applyObservation(state, observation(y, "accessed"), { entryId: "e2", maxSources: 2 });
    state = applyObservation(state, observation(z, "accessed"), { entryId: "e3", maxSources: 2 });
    state = applyObservation(state, observation(z, "accessed"), { entryId: "e4", maxSources: 2 });
    state = applyObservation(state, observation(x, "cited"), { entryId: "e5", maxSources: 2 });

    expect(state.records.size).toBe(2);
    expect(state.skippedObservations).toBe(2);
    const xRecord = state.records.get(sourceId("web", x));
    expect(xRecord?.observationCount).toBe(2);
    expect(xRecord?.evidence.has("cited")).toBe(true);
    expect(state.records.has(sourceId("web", z))).toBe(false);
  });
});
