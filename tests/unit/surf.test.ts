import { describe, expect, it } from "vitest";

import { extractSurfObservation, parseSurfCommand, parseSurfEnvelope } from "../../src/adapters/surf.js";

function output(data: Record<string, unknown>): string {
  return `some noise\n${JSON.stringify({ piSourcesSurf: 1, ok: true, data })}`;
}

describe("Surf 适配器", () => {
  it("只接受单个 wrapper 调用，拒绝 shell 组合", () => {
    expect(parseSurfCommand("node /opt/pi-sources-surf.mjs read https://example.com --session s1")).toEqual({
      mode: "read",
      url: "https://example.com",
      session: "s1",
    });
    expect(parseSurfCommand("PI_SOURCES_ALLOW_LOOPBACK=1 pi-sources-surf read https://example.com")).toEqual({
      mode: "read",
      url: "https://example.com",
    });
    expect(parseSurfCommand("surf go https://example.com")).toBeUndefined();
    expect(parseSurfCommand("node pi-sources-surf.mjs read https://example.com | tee out")).toBeUndefined();
    expect(parseSurfCommand("node pi-sources-surf.mjs read https://example.com; rm -rf /")).toBeUndefined();
    expect(parseSurfCommand("node pi-sources-surf.mjs read file:///etc/passwd")).toBeUndefined();
  });

  it("成功且 ready 的非空正文才标 accessed", () => {
    const command = parseSurfCommand("pi-sources-surf read https://example.com");
    const observation = extractSurfObservation(
      command,
      output({ url: "https://example.com/final", title: "Example", content: "hello", contentStatus: "ready" }),
    );
    expect(observation).toEqual({
      kind: "web",
      uri: "https://example.com/final",
      evidence: "accessed",
      adapter: "surf",
      title: "Example",
    });
  });

  it("A23: soft-fail、login、challenge、空内容不冒充 accessed", () => {
    const command = parseSurfCommand("pi-sources-surf read https://example.com");
    for (const status of ["login", "challenge", "empty", "loading", "error", "not-found"]) {
      expect(
        extractSurfObservation(
          command,
          output({ url: "https://example.com", content: "x", contentStatus: status }),
        ),
      ).toBeUndefined();
    }
    expect(extractSurfObservation(command, output({ url: "https://example.com", content: "  ", contentStatus: "ready" }))).toBeUndefined();
    expect(
      extractSurfObservation(command, '{"piSourcesSurf":1,"ok":false,"error":{"code":"read_failed"}}'),
    ).toBeUndefined();
    expect(extractSurfObservation(command, "plain surf text")).toBeUndefined();
  });

  it("locate 只产生 discovered", () => {
    const command = parseSurfCommand("pi-sources-surf locate https://example.com");
    const observation = extractSurfObservation(command, output({ url: "https://example.com", title: "T" }));
    expect(observation?.evidence).toBe("discovered");
  });

  it("解析 interleaved 输出中的 envelope", () => {
    const envelope = parseSurfEnvelope([{ type: "text", text: output({ url: "https://example.com" }) }]);
    expect(envelope?.piSourcesSurf).toBe(1);
  });
});
