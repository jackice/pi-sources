# Acceptance

Run date: 2026-12-01. Environment: macOS 25.6.0 arm64, Node 25.9.0, Pi 1.7.0, pi-ui 0.9.3,
Surf 2.20.0. Commit recorded at release time.

Status values: PASS (evidence below), PARTIAL (path exists but a required real/mode combination
was not executed), BLOCKED (host capability absent), PENDING (review/release step).

| ID | Status | Evidence | Note |
|---|---|---|---|
| A01 | PASS | `tests/unit/normalize.test.ts` | host case, default port, utm |
| A02 | PASS | `tests/unit/normalize.test.ts` | path/query/trailing slash/hash |
| A03 | PASS | `tests/unit/normalize.test.ts`, `tests/security/review-regressions.test.ts` | userinfo/scheme/query/fragment/private/mapped IPv6 |
| A04 | PASS | `tests/unit/normalize.test.ts`, `tests/unit/view.test.ts` | CJK/emoji/ANSI/OSC/bidi and widths |
| A05 | PASS | `tests/security/bounds.test.ts` | unknown version, 100-item truncation, 16 KiB reject, 500-item bound |
| A06 | PARTIAL | `tests/security/bounds.test.ts` | binding rejects outside/symlink/secret/non-Markdown; not re-run through a real out-of-cwd Pi read |
| A07 | PASS | `tests/unit/registry.test.ts` | locator merge and count |
| A08 | PASS | `tests/unit/registry.test.ts` | evidence union, cited-only not accessed |
| A09 | PASS | `tests/unit/registry.test.ts` | limit 2: X/Y kept, 2 skipped, X updated |
| A10 | PASS | `.p0/rpc/events.jsonl` | empty session, 0 sources |
| A11 | PASS | `docs/evidence/tui-resume.txt`, `docs/evidence/resume-hash.txt` | session file hash/line count unchanged across resume; HUD rebuilt |
| A12 | PARTIAL | `tests/unit/controller.test.ts` | shutdown clears, new session rebuilds; `/reload` not automated |
| A13 | PASS | `.p0/rpc/rpc-report.json` | branch B `hasSurf=false`, branch A `hasSurf=true`, shared read kept |
| A14 | PARTIAL | `.p0/rpc/rpc-report.json` | fork at first user message: 3 entries, no Surf; only one fork direction asserted |
| A15 | BLOCKED | — | parallel reverse completion not exercised by the scripted provider |
| A16 | PARTIAL | `.p0/rpc/rpc-report.json` | manual compact keeps both details; post-compaction restart/fork not asserted |
| A17 | PARTIAL | `tests/security/bounds.test.ts` | bad envelope skipped; real cancel/close paths not asserted |
| A18 | BLOCKED | — | no web-search tool on Pi 1.7.0 |
| A19 | BLOCKED | — | no web fetch/read tool on Pi 1.7.0 |
| A20 | BLOCKED | — | no GitHub tool on Pi 1.7.0 |
| A21 | PARTIAL | `bin/pi-sources-surf.mjs` manual run | `locate` returns final URL; not driven through a Pi turn |
| A22 | PASS | `docs/evidence/rpc-report.json`, `.p0/compat*` | wrapper URL/content in one read, both middleware orders |
| A23 | PARTIAL | `tests/unit/surf.test.ts` | synthetic soft-fail/login/challenge/empty rejected; live error transcript not saved |
| A24 | PARTIAL | `tests/unit/surf.test.ts` | complex shell rejected; multi-tab/truncation not exercised |
| A25 | PASS | `.p0/rpc/rpc-report.json` | real Markdown read, target URI persisted |
| A26 | PASS | `tests/security/bounds.test.ts` | source/secret/directory paths rejected |
| A27 | PARTIAL | `tests/unit/assistant.test.ts`, `tests/unit/controller.test.ts` | merge logic unit-tested; real three-group GitHub URLs blocked |
| A28 | PASS | `tests/unit/assistant.test.ts` | fenced/inline/HTML/image/thinking excluded |
| A29 | PASS | `docs/evidence/request-ab.md` | normalized request bodies identical in both load orders |
| A30 | PASS | `tests/unit/controller.test.ts`, `tests/security/review-regressions.test.ts` | duplicate namespace, invalid details, no phantom observation; throwing adapter not injected |
| A31 | PARTIAL | `tests/unit/controller.test.ts` | disabled collection keeps history; live toggle/reopen not run |
| A32 | PASS | `docs/evidence/request-ab.md` | 3/3 normalized requests identical, no envelope in model context |
| A33 | PASS | `docs/evidence/tui-panel.txt` | HUD hidden for empty/discovered-only (unit), shown as `Sources (3) · 2 accessed · 1 linked` in TUI |
| A34 | PASS | `docs/evidence/tui-panel.txt`, `docs/evidence/tui-search.txt`, `docs/evidence/tui-search-exit.txt` | Tab filter, `/` search `codex`, empty result, Esc exits search in a real PTY |
| A35 | PASS | `tests/unit/view.test.ts` | widths 0/1/2/20/40/80/120, CJK/emoji/ANSI |
| A36 | BLOCKED | — | Goal/TODO/footer coexistence not run in a real TUI |
| A37 | PASS | `tests/unit/view.test.ts`, `docs/evidence/tui-panel.txt` | empty, no-match and limit text |
| A38 | PARTIAL | `tests/unit/view.test.ts` | protocol allowlist + local revalidation tested; no real `open` action |
| A39 | BLOCKED | — | clipboard success/failure not executed |
| A40 | PASS | `tests/unit/config.test.ts` | invalid/missing config defaults, clamp, unknown keys |
| A41 | PASS | `.p0/json`, `.p0/mem`, `.p0/rpc`, `docs/evidence/tui-*.txt` | TUI HUD/panel/resume, JSON stdout 15/15 valid, RPC no `/sources`, print exit 0, ephemeral session |
| A42 | PASS | `bench/raw/startup.json` | P50 0.9 ms, P95 14.3 ms over 30 pairs |
| A43 | PASS | `bench/raw/core.csv` | P95: 0.0002 / 0.025 / 0.134 ms |
| A44 | PASS | `bench/raw/core.csv`, `bench/raw/heap.json` | core rebuild P95 9.9 ms; retained 1000-source heap 0.657 MiB |
| A45 | PASS | `bench/raw/core.csv` | 10000/5000 append ratio 1.67 (limit 2.5), no branch scan |
| A46 | PASS | `bench/raw/core.csv` | filter + render P95 0.25 ms |
| A47 | PASS | `bench/raw/heap.json` | 100 cycles: 0.58 MiB after GC |
| A48 | PARTIAL | `tests/unit/controller.test.ts` | adapter/namespace failures isolated; persistence failure not injected |
| A49 | PARTIAL | `pnpm pack` output | tarball manifest inspected; install against multiple endpoints not run |
| A50 | BLOCKED | — | upgrade/uninstall with old sessions not executed |
| A51 | PASS | reviewer reports in `docs/review-handoff.md` | initial review: 1 blocker/1 high, both fixed; focused re-review: 0 blocker/high, 2 patch mediums fixed, remaining wrapper parity gap fixed |
| A52 | PARTIAL | this file, `docs/compatibility.md`, `bench/report.md` | docs complete; stable release still blocked by A18–A20 and unverified multi-endpoint install |

MVP release is not claimed. Web search/fetch and GitHub remain BLOCKED by the user-approved
Pi-only scope; TUI interaction cases need a real PTY run before any stable release.
