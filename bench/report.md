# Benchmark report

Environment: macOS 25.6.0 arm64, Node 25.9.0, Pi 1.7.0, Surf 2.20.0. Lockfile resolution is
committed. Raw data: `bench/raw/core.csv`, `bench/raw/heap.json`, `bench/raw/startup.json`.

## Core hot paths (`pnpm bench`)

| Case | P50 ms | P95 ms | P99 ms | Gate |
|---|---:|---:|---:|---|
| A43 unrelated tool event | 0.0001 | 0.0002 | 0.0004 | P95 ≤ 0.1 PASS |
| A43 adapter hot path (32 sources) | 0.0193 | 0.0256 | 0.0429 | P95 ≤ 2 PASS |
| A43 worst legal input | 0.1087 | 0.1334 | 0.1496 | P95 ≤ 10 PASS |
| A44 rebuild 1000 sources / 10000 entries | 8.5793 | 10.3139 | 13.9374 | P95 ≤ 100 PASS |
| A45 5000 appends | 17.9326 | 17.9326 | 17.9326 | — |
| A45 10000 appends | 33.059 | 33.059 | 33.059 | — |
| A45 growth ratio | 1.8435 | 1.8435 | 1.8435 | ≤ 2.5 PASS |
| A46 search/render 1000 sources | 0.2104 | 0.3059 | 0.4796 | P95 ≤ 16 PASS |

A45 harness asserts that `getBranch`/`getEntries` are never called during normal appends; the
controller applies committed turn entries from `turn_end` instead of rescanning the branch.
A43 hot path includes Surf command/envelope parsing, URL normalization, envelope build and reducer
merge. A46 includes `filterSources` plus panel render. A44 measures the core branch rebuild.

## Heap (`pnpm bench:heap`, Node `--expose-gc`)

```json
{"projectionHeapMiB": 0.657, "cyclesHeapMiB": 0.574, "retainedSources": 1000, "projectionBytes": 2666000, "sampleMs": 15.418}
```

The projection fixture is scoped so the 10k entries are collected before measuring; the retained
1000-source index is 0.657 MiB, below the 5 MiB gate. 100 session/panel cycles retain 0.574 MiB
after GC, below the 2 MiB gate.

## Cold start (`pnpm bench:startup`)

30 alternating pairs, empty session, one Hello turn through the offline provider:

```json
{"samples": 30, "deltaP50Ms": 0.11, "deltaP95Ms": 6.633, "deltaP99Ms": 16.33}
```

Gate P95 ≤ 30 ms PASS. The first measurement attempt without lazy module loading was 34–59 ms;
the extension now loads the controller/adapters/UI only when a relevant event occurs, and never
loads the Markdown parser or pi-ui for a text-only Hello turn.

## A32/A29 request comparison

Normalized request bodies (dynamic ports, Surf session name and tab id removed) are identical
between enabled and disabled runs for all three requests of the scripted turn, and for both
middleware load orders with hashline + pi-tool-ui. Evidence directories: `.p0/ab-real`,
`.p0/ab-base`, `.p0/compat`, `.p0/compat2`, `.p0/c1-base`, `.p0/c2-base`.
