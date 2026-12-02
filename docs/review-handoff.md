# Review handoff

## Goal

Verify the P0/P1 pi-sources prototype against `dotfiles/docs/pi-sources/pi-sources-implementation-plan-v1.md`:
branch-safe persistence, Surf/local-document/assistant collectors, privacy bounds, UI contract, and
the truthfulness of the recorded acceptance status.

## Scope

- `src/` — extension wiring, controller, core validation/normalization/reducer/projection, adapters, UI.
- `bin/pi-sources-surf.mjs` — structured Surf wrapper.
- `tests/{unit,security,integration,compat,bench}` and `scripts/p0/*` — evidence harnesses.
- `docs/{compatibility,architecture,acceptance}.md`, `bench/report.md`, `README.md` — claims and status.
- Out of scope: publishing, installing into the user's Pi profile, modifying pi-ui/pi-tool-ui/hashline.

## Plan

`dotfiles/docs/pi-sources/pi-sources-implementation-plan-v1.md` (v1.2). User-approved scope: Pi 1.7.0
only; web search/fetch and GitHub are BLOCKED because the host has no such tools.

## Implementation summary

- Details namespace `pi-sources` on real `toolResult`; no `appendEntry`, no model-facing tool.
- Deterministic reducer with 2000-source cap, evidence union, locator merge; branch projection from
  raw entries; incremental `turn_end` application (no `getBranch` on normal appends).
- Surf adapter accepts only a single shell-free `pi-sources-surf read|locate` invocation and the
  wrapper's strict JSON. Local document adapter binds the read target before execution, rechecks
  dev/ino/size/mtime, and rejects symlink/outside/secret/non-Markdown paths. Assistant citations use
  a Markdown AST and ignore code.
- Lazy module loading keeps print-mode cold start cheap; TUI registers `/sources` and HUD only.
- 64 unit/security tests, real RPC integration, dual middleware-order compatibility, benchmarks.

Known gaps: no real PTY/TUI interaction test, no Windows action test, web/GitHub adapters intentionally
absent, A51 itself was pending before this review.

## Verification evidence

- `pnpm typecheck` — PASS
- `pnpm lint` — warnings only (intentional control-char regex, optional-chaining style)
- `pnpm test` — 45 PASS
- `RUN_PI_INTEGRATION=1 pnpm test:integration` — PASS (2.2 s, real Pi RPC)
- `RUN_PI_COMPAT=1 pnpm test:compat` — PASS (both load orders)
- `pnpm bench` — all gates PASS (A43 P95 0.0002/0.0034/0.1325 ms, A44 10.37 ms, A45 ratio 1.81, A46 0.07 ms)
- `pnpm bench:heap` — 0.58 MiB / 100 cycles, PASS
- `pnpm bench:startup` — P95 10.99 ms, PASS
- `node scripts/p0/rpc-driver.mjs` — branch B excludes Surf, branch A includes it; compaction keeps
  both envelopes; fork excludes later entries
- `pnpm pack` — 68 files, includes `dist/index.js`, bin, docs

Remaining risks: A06 not re-run as a real out-of-cwd Pi read; A21 only wrapper-level; A27
GitHub-specific cases blocked; Windows actions unverified; multi-endpoint install unverified.

## Review outcome

- Initial independent review: 1 blocker (Surf URL not normalized) + 1 high (turn_end index
  misattribution), plus mediums (phantom observation, fragment tokens, private-host forms,
  denyHosts scope, RPC notify, random-ID ordering, newline injection, readiness unknown,
  request-derived locator). All fixed in `49f6392` with regression tests.
- Focused re-review: 0 blocker/high; 2 newly introduced mediums (denyHosts FQDN trailing dot,
  fallback double-count) and one vacuous ordering test fixed in the follow-up commit. Wrapper
  fe80/fc00/100.64 parity also fixed.
- A51 can be recorded PASS. A16 was initially reported as a host limitation, then corrected: the fork
target was on a sibling branch; forking on the compacted branch inherits all sources.
