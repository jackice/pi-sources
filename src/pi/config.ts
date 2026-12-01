import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { isPlainRecord } from "../core/guards.js";
import { LIMITS } from "../core/types.js";

export interface SourcesConfig {
  enabled: boolean;
  hud: boolean;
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

function agentDirectory(): string {
  return process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
}

export function configPath(): string {
  return process.env.PI_SOURCES_CONFIG ?? join(agentDirectory(), "pi-sources.json");
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** 配置损坏时使用安全默认，并让调用方只提示一次。 */
export function parseConfig(raw: unknown): LoadedConfig["config"] {
  if (!isPlainRecord(raw)) return { ...DEFAULT_CONFIG };
  const adapters = isPlainRecord(raw.adapters) ? raw.adapters : {};
  const denyHosts = Array.isArray(raw.denyHosts)
    ? raw.denyHosts.filter((host): host is string => typeof host === "string" && host.length > 0).slice(0, 200)
    : [];
  const maxSources =
    typeof raw.maxSources === "number" && Number.isSafeInteger(raw.maxSources) && raw.maxSources > 0
      ? Math.min(raw.maxSources, LIMITS.maxSources)
      : LIMITS.maxSources;
  return {
    enabled: asBoolean(raw.enabled, DEFAULT_CONFIG.enabled),
    hud: asBoolean(raw.hud, DEFAULT_CONFIG.hud),
    includeDiscovered: asBoolean(raw.includeDiscovered, DEFAULT_CONFIG.includeDiscovered),
    adapters: {
      surf: asBoolean(adapters.surf, DEFAULT_CONFIG.adapters.surf),
      document: asBoolean(adapters.document, DEFAULT_CONFIG.adapters.document),
    },
    denyHosts,
    maxSources,
    allowPrivateHosts: process.env.PI_SOURCES_ALLOW_LOOPBACK === "1",
  };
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
    return { config: parseConfig(JSON.parse(text)), path };
  } catch {
    return { config: parseConfig(undefined), path, error: "配置文件不是合法 JSON，已使用安全默认值。" };
  }
}
