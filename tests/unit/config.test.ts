import { describe, expect, it } from "vitest";

import { DEFAULT_CONFIG, parseConfig } from "../../src/pi/config.js";

describe("A40: 配置校验", () => {
  it("缺失或非法配置使用安全默认值", () => {
    expect(parseConfig(undefined)).toEqual({ ...DEFAULT_CONFIG, allowPrivateHosts: false });
    expect(parseConfig("broken")).toEqual({ ...DEFAULT_CONFIG, allowPrivateHosts: false });
    expect(parseConfig({ adapters: "no", denyHosts: [1, "example.com", null], maxSources: -1 })).toEqual({
      ...DEFAULT_CONFIG,
      denyHosts: ["example.com"],
      allowPrivateHosts: false,
    });
  });

  it("未知键被忽略，已知键生效并受限", () => {
    const config = parseConfig({
      enabled: false,
      hud: false,
      includeDiscovered: true,
      adapters: { surf: false, document: true },
      denyHosts: ["evil.example"],
      maxSources: 999999,
      unknown: true,
    });
    expect(config.enabled).toBe(false);
    expect(config.hud).toBe(false);
    expect(config.includeDiscovered).toBe(true);
    expect(config.adapters).toEqual({ surf: false, document: true });
    expect(config.denyHosts).toEqual(["evil.example"]);
    expect(config.maxSources).toBe(2000);
  });
});
