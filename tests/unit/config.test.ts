import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { DEFAULT_CONFIG, loadConfig, parseConfig } from "../../src/pi/config.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function configFile(raw: unknown): string {
  const root = mkdtempSync(join(tmpdir(), "pi-sources-config-"));
  roots.push(root);
  const path = join(root, "pi-sources.json");
  writeFileSync(path, JSON.stringify(raw));
  return path;
}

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

describe("V17: hudIcons 配置", () => {
  it("缺失时默认启用图标", () => {
    expect(parseConfig(undefined).hudIcons).toBe(true);
    expect(parseConfig({ hud: true }).hudIcons).toBe(true);
    expect(DEFAULT_CONFIG.hudIcons).toBe(true);
  });

  it("显式 false 关闭 PUA", () => {
    expect(parseConfig({ hudIcons: false }).hudIcons).toBe(false);
    expect(parseConfig({ hudIcons: true }).hudIcons).toBe(true);
  });

  it("非法值回退默认并沿用一次性配置提示", () => {
    const path = configFile({ hudIcons: "no" });
    const previous = process.env.PI_SOURCES_CONFIG;
    process.env.PI_SOURCES_CONFIG = path;
    try {
      const loaded = loadConfig();
      expect(loaded.config.hudIcons).toBe(true);
      expect(loaded.error).toBe("配置文件包含非法值，非法项已使用安全默认值。");
      const valid = configFile({ hudIcons: false });
      process.env.PI_SOURCES_CONFIG = valid;
      expect(loadConfig().config.hudIcons).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.PI_SOURCES_CONFIG;
      else process.env.PI_SOURCES_CONFIG = previous;
    }
  });
});
