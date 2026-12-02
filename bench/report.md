# Benchmark report

Environment: macOS 25.6.0 arm64, Node 25.9.0, Pi 1.7.0, Surf 2.20.0. Lockfile resolution is
committed. Raw data: `bench/raw/core.csv`, `bench/raw/heap.json`, `bench/raw/startup.json`.

## Core hot paths (`pnpm bench`)

| Case | P50 ms | P95 ms | P99 ms | Gate |
|---|---:|---:|---:|---|
| A43 unrelated tool event | 0.0001 | 0.0002 | 0.0004 | P95 ≤ 0.1 PASS |
| A43 adapter hot path (32 sources) | 0.0184 | 0.0251 | 0.04 | P95 ≤ 2 PASS |
| A43 worst legal input | 0.1064 | 0.1338 | 0.1488 | P95 ≤ 10 PASS |
| A44 rebuild 1000 sources / 10000 entries | 8.288 | 9.9292 | 13.626 | P95 ≤ 100 PASS |
| A45 5000 appends | 18.2176 | 18.2176 | 18.2176 | — |
| A45 10000 appends | 30.5123 | 30.5123 | 30.5123 | — |
| A45 growth ratio | 1.6749 | 1.6749 | 1.6749 | ≤ 2.5 PASS |
| A46 search/render 1000 sources | 0.1916 | 0.2489 | 0.4254 | P95 ≤ 16 PASS |

A45 harness asserts that `getBranch`/`getEntries` are never called during normal appends; the
controller applies committed turn entries from `turn_end` instead of rescanning the branch.
A43 hot path includes Surf command/envelope parsing, URL normalization, envelope build and reducer
merge. A46 includes `filterSources` plus panel render. A44 measures the core branch rebuild.

## Heap (`pnpm bench:heap`, Node `--expose-gc`)

```json
{"projectionHeapMiB": 0.657, "cyclesHeapMiB": 0.573, "retainedSources": 1000, "projectionBytes": 2666000, "sampleMs": 15.072}
```

The projection fixture is scoped so the 10k entries are collected before measuring; the retained
1000-source index is 0.657 MiB, below the 5 MiB gate. 100 session/panel cycles retain 0.573 MiB
after GC, below the 2 MiB gate.

## Cold start (`pnpm bench:startup`)

30 alternating pairs, empty session, one Hello turn through the offline provider:

```json
{"samples": 30, "deltaP50Ms": 0.943, "deltaP95Ms": 14.291, "deltaP99Ms": 16.037}
```

Gate P95 ≤ 30 ms PASS. The first measurement attempt without lazy module loading was 34–59 ms;
the extension now loads the controller/adapters/UI only when a relevant event occurs, and never
loads the Markdown parser or pi-ui for a text-only Hello turn.

## A32/A29 request comparison

Normalized request bodies (dynamic ports, Surf session name and tab id removed) are identical
between enabled and disabled runs for all three requests of the scripted turn, and for both
middleware load orders with hashline + pi-tool-ui. Evidence directories: `.p0/ab-real`,
`.p0/ab-base`, `.p0/compat`, `.p0/compat2`, `.p0/c1-base`, `.p0/c2-base`.
