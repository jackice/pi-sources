import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { isPlainRecord } from "../core/guards.js";
import { LIMITS } from "../core/types.js";

export interface SourcesConfig {
  enabled: boolean;
  hud: boolean;
  /** false 时 HUD 只输出 ASCII，不出现 PUA 字形。 */
  hudIcons: boolean;
  includeDiscovered: boolean;
  adapters: {
    surf: boolean;
    document: boolean;
  };
  denyHosts: readonly string[];
  maxSources: number;
  /** 仅供本地测试；生产配置不暴露该开关。 */
  allowPrivateHosts: boolean;
}

export const DEFAULT_CONFIG: SourcesConfig = {
  enabled: true,
  hud: true,
  hudIcons: true,
  includeDiscovered: false,
  adapters: { surf: true, document: true },
  denyHosts: [],
  maxSources: LIMITS.maxSources,
  allowPrivateHosts: false,
};

export interface LoadedConfig {
  config: SourcesConfig;
  error?: string;
  path: string;
}

interface ParsedConfig {
  config: SourcesConfig;
  invalid: boolean;
}

function agentDirectory(): string {
  return process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
}

export function configPath(): string {
  return process.env.PI_SOURCES_CONFIG ?? join(agentDirectory(), "pi-sources.json");
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function parseDetailed(raw: unknown): ParsedConfig {
  if (!isPlainRecord(raw)) {
    return {
      config: { ...DEFAULT_CONFIG, allowPrivateHosts: process.env.PI_SOURCES_ALLOW_LOOPBACK === "1" },
      invalid: false,
    };
  }
  let invalid = false;
  if (raw.adapters !== undefined && !isPlainRecord(raw.adapters)) invalid = true;
  for (const key of ["enabled", "hud", "hudIcons", "includeDiscovered"] as const) {
    if (raw[key] !== undefined && typeof raw[key] !== "boolean") invalid = true;
  }
  const adapters = isPlainRecord(raw.adapters) ? raw.adapters : {};
  for (const key of ["surf", "document"] as const) {
    if (adapters[key] !== undefined && typeof adapters[key] !== "boolean") invalid = true;
  }
  if (raw.denyHosts !== undefined) {
    if (!Array.isArray(raw.denyHosts) || raw.denyHosts.some((host) => typeof host !== "string")) invalid = true;
  }
  if (raw.maxSources !== undefined) {
    if (
      typeof raw.maxSources !== "number" ||
      !Number.isSafeInteger(raw.maxSources) ||
      raw.maxSources <= 0 ||
      raw.maxSources > LIMITS.maxSources
    ) {
      invalid = true;
    }
  }

  const denyHosts = Array.isArray(raw.denyHosts)
    ? raw.denyHosts.filter((host): host is string => typeof host === "string" && host.length > 0).slice(0, 200)
    : [];
  const maxSources =
    typeof raw.maxSources === "number" && Number.isSafeInteger(raw.maxSources) && raw.maxSources > 0
      ? Math.min(raw.maxSources, LIMITS.maxSources)
      : LIMITS.maxSources;
  const config: SourcesConfig = {
    enabled: asBoolean(raw.enabled, DEFAULT_CONFIG.enabled),
    hud: asBoolean(raw.hud, DEFAULT_CONFIG.hud),
    hudIcons: asBoolean(raw.hudIcons, DEFAULT_CONFIG.hudIcons),
    includeDiscovered: asBoolean(raw.includeDiscovered, DEFAULT_CONFIG.includeDiscovered),
    adapters: {
      surf: asBoolean(adapters.surf, DEFAULT_CONFIG.adapters.surf),
      document: asBoolean(adapters.document, DEFAULT_CONFIG.adapters.document),
    },
    denyHosts,
    maxSources,
    allowPrivateHosts: process.env.PI_SOURCES_ALLOW_LOOPBACK === "1",
  };
  return { config, invalid };
}

/** 配置损坏时使用安全默认，并让调用方只提示一次。 */
export function parseConfig(raw: unknown): SourcesConfig {
  return parseDetailed(raw).config;
}

export function loadConfig(): LoadedConfig {
  const path = configPath();
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return { config: parseConfig(undefined), path };
  }
  try {
    const parsed = parseDetailed(JSON.parse(text));
    if (parsed.invalid) {
      return { config: parsed.config, path, error: "配置文件包含非法值，非法项已使用安全默认值。" };
    }
    return { config: parsed.config, path };
  } catch {
    return { config: parseConfig(undefined), path, error: "配置文件不是合法 JSON，已使用安全默认值。" };
  }
}
