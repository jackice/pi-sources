import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import { createHudBinding, type HudComponent } from "../../src/pi/hud-binding.js";
import { renderSourcesHud } from "../../src/ui/hud.js";
import type { HudRenderModel, HudTheme } from "../../src/ui/hud-layout.js";

const outDir = join(process.cwd(), "bench", "raw");
mkdirSync(outDir, { recursive: true });

const theme: HudTheme = {
  fg(token: string, text: string): string {
    const codes: Record<string, number> = { text: 37, muted: 90, accent: 36 };
    return `\x1b[${codes[token] ?? 39}m${text}\x1b[39m`;
  },
  bold: (text: string) => text,
};

const model: HudRenderModel = { total: 2, accessed: 2, cited: 0, icons: true };

function p(values: number[], fraction: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))] ?? 0;
}

function sample(run: () => void, iterations: number): number[] {
  for (let index = 0; index < 100; index += 1) run();
  const samples: number[] = [];
  for (let index = 0; index < iterations; index += 1) {
    const start = performance.now();
    run();
    samples.push((performance.now() - start) * 1000);
  }
  return samples;
}

interface Row {
  p50Us: number;
  p95Us: number;
  p99Us: number;
  iterations: number;
  layouts?: number;
  requestRenders?: number;
}

const report: Record<string, Row> = {};
let failed = false;
for (const width of [20, 80, 120]) {
  const samples = sample(() => renderSourcesHud(model, width - 2, theme), 1000);
  const row = {
    p50Us: Number(p(samples, 0.5).toFixed(3)),
    p95Us: Number(p(samples, 0.95).toFixed(3)),
    p99Us: Number(p(samples, 0.99).toFixed(3)),
    iterations: samples.length,
  };
  report[`uncached-${width}`] = row;
  if (row.p95Us > 1000) failed = true;
}

let layoutCalls = 0;
let requestRenders = 0;
let widget: HudComponent | undefined;
const host = {
  setWidget(_key: string, content: ((tui: { requestRender(): void }, hudTheme: HudTheme) => HudComponent) | undefined) {
    if (!content) {
      widget = undefined;
      return;
    }
    widget = content({ requestRender: () => (requestRenders += 1) }, theme);
  },
};
const binding = createHudBinding(host, "pi-sources", (renderModel, width, renderTheme) => {
  layoutCalls += 1;
  return renderSourcesHud(renderModel, width, renderTheme);
});
binding.update(model);
widget?.render(118);
layoutCalls = 0;
const cached = sample(() => widget?.render(118), 1000);
for (let index = 0; index < 1000; index += 1) binding.update(model);
report.cached = {
  p50Us: Number(p(cached, 0.5).toFixed(3)),
  p95Us: Number(p(cached, 0.95).toFixed(3)),
  p99Us: Number(p(cached, 0.99).toFixed(3)),
  iterations: cached.length,
  layouts: layoutCalls,
  requestRenders,
};
if (layoutCalls !== 0 || requestRenders !== 0) failed = true;

const output = { platform: process.platform, node: process.versions.node, model, report };
writeFileSync(join(outDir, "hud.json"), `${JSON.stringify(output, null, 2)}\n`);
console.log(JSON.stringify(output, null, 2));
if (failed) {
  console.error("HUD 未缓存 P95 超过 1ms");
  process.exitCode = 1;
}
