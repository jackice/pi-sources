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
| A06 | PASS | `docs/evidence/security-reads.txt` | real Pi reads of outside-cwd, `.env`, symlink and source file produce no envelope; only `docs/ok.md` persists. Residual same-inode TOCTOU documented. |
| A07 | PASS | `tests/unit/registry.test.ts` | locator merge and count |
| A08 | PASS | `tests/unit/registry.test.ts` | evidence union, cited-only not accessed |
| A09 | PASS | `tests/unit/registry.test.ts` | limit 2: X/Y kept, 2 skipped, X updated |
| A10 | PASS | `.p0/rpc/events.jsonl` | empty session, 0 sources |
| A11 | PASS | `docs/evidence/tui-resume.txt`, `docs/evidence/resume-hash.txt` | session file hash/line count unchanged across resume; HUD rebuilt |
| A12 | PASS | `docs/evidence/reload-events.txt`, `docs/evidence/tui-coexist-after-reload.txt` | real `/reload` fires `session_start reason=reload`, rebuilds HUD from the branch |
| A13 | PASS | `.p0/rpc/rpc-report.json` | branch B `hasSurf=false`, branch A `hasSurf=true`, shared read kept |
| A14 | PASS | `docs/evidence/rpc-report.json` | fork after sources inherits read+Surf, fork advances independently, original stays 15 entries with unchanged leaf |
| A15 | PASS | `docs/evidence/parallel-order.txt` | small read completed first; persisted entries stayed in assistant source order with matching toolCallIds |
| A16 | PASS | `docs/evidence/rpc-report.json`, `docs/evidence/tui-compact-resume.txt`, `docs/evidence/fork-after-compact.txt` | manual compact keeps both envelopes; resume rebuilds 3 sources; fork on the compacted branch inherits both read and Surf entries |
| A17 | PASS | `docs/evidence/abort-report.json`, `docs/evidence/bad-envelope.txt`, `docs/evidence/bad-envelope-events.txt` | abort keeps committed read envelope, aborted assistant not cited; unknown envelope version skips without crash |
| A18 | NOT_APPLICABLE | — | supported profile is Pi tools only; host has no web-search tool |
| A19 | NOT_APPLICABLE | — | supported profile is Pi tools only; host has no fetch/read tool |
| A20 | NOT_APPLICABLE | — | supported profile is Pi tools only; host has no GitHub tool |
| A21 | PASS | `docs/evidence/locate.txt` | `pi-sources-surf locate` driven through Pi produced a `discovered` observation |
| A22 | PASS | `docs/evidence/rpc-report.json`, `.p0/compat*` | wrapper URL/content in one read, both middleware orders |
| A23 | PASS | `tests/unit/surf.test.ts`, `docs/evidence/surf-error.txt` | login/challenge/empty/soft-fail synthetic cases and a live connection-error read are rejected |
| A24 | PASS | `docs/evidence/surf-sessions.txt`, `docs/evidence/host-truncation.txt` | two sessions keep distinct URLs/titles; complex shell rejected; oversized page fails closed without an envelope |
| A25 | PASS | `.p0/rpc/rpc-report.json` | real Markdown read, target URI persisted |
| A26 | PASS | `docs/evidence/security-reads.txt`, `tests/security/bounds.test.ts` | real source read and synthetic dir/secret paths produce no envelope |
| A27 | PASS | `docs/evidence/tui-compact-resume.txt` | real TUI session shows 3 sources / 2 accessed / 2 linked, i.e. one Surf page merged with its assistant citation; GitHub-specific groups remain blocked |
| A28 | PASS | `tests/unit/assistant.test.ts` | fenced/inline/HTML/image/thinking excluded |
| A29 | PASS | `docs/evidence/request-ab.md` | normalized request bodies identical in both load orders |
| A30 | PASS | `tests/unit/controller.test.ts`, `tests/security/review-regressions.test.ts` | duplicate namespace, invalid details, no phantom observation; throwing adapter not injected |
| A31 | PASS | `docs/evidence/adapter-toggle.txt`, `docs/evidence/tui-adapter-toggle-resume.txt` | disabled adapters wrote no envelope; re-enabled run collected; reopened session shows 1 source |
| A32 | PASS | `docs/evidence/request-ab.md` | 3/3 normalized requests identical, no envelope in model context |
| A33 | PASS | `docs/evidence/tui-panel.txt` | HUD hidden for empty/discovered-only (unit), shown as the old `Sources (3) · 2 accessed · 1 linked`; v0.2.0 layout is covered by `docs/evidence/hud-0.2.0.md` |
| A34 | PASS | `docs/evidence/tui-panel.txt`, `docs/evidence/tui-search.txt`, `docs/evidence/tui-search-exit.txt` | Tab filter, `/` search `codex`, empty result, Esc exits search in a real PTY |
| A35 | PASS | `tests/unit/view.test.ts` | widths 0/1/2/20/40/80/120, CJK/emoji/ANSI |
| A36 | PASS | `docs/evidence/tui-coexist-todo.txt` | Goal status, session TODO tree, Sources HUD and footer render together in a real TUI; HUD theme switching is exercised in `docs/evidence/hud-0.2.0.md` |
| A37 | PASS | `tests/unit/view.test.ts`, `docs/evidence/tui-panel.txt` | empty, no-match and limit text |
| A38 | PASS | `tests/unit/actions.test.ts` | platform `open` mock receives only the URL via argv; local file revalidation and protocol rejection covered |
| A39 | PASS | `tests/unit/actions.test.ts` | platform `pbcopy` mock receives exact URL via stdin; missing tool returns failure |
| A40 | PASS | `tests/unit/config.test.ts` | invalid/missing config defaults, clamp, unknown keys |
| A41 | PASS | `.p0/json`, `.p0/mem`, `.p0/rpc`, `docs/evidence/tui-*.txt` | TUI HUD/panel/resume, JSON stdout 15/15 valid, RPC no `/sources`, print exit 0, ephemeral session |
| A42 | PASS | `bench/raw/startup.json` | P50 0.9 ms, P95 14.3 ms over 30 pairs |
| A43 | PASS | `bench/raw/core.csv` | P95: 0.0002 / 0.025 / 0.134 ms |
| A44 | PASS | `bench/raw/core.csv`, `bench/raw/heap.json` | core rebuild P95 9.9 ms; retained 1000-source heap 0.657 MiB |
| A45 | PASS | `bench/raw/core.csv` | 10000/5000 append ratio 1.67 (limit 2.5), no branch scan |
| A46 | PASS | `bench/raw/core.csv` | filter + render P95 0.25 ms |
| A47 | PASS | `bench/raw/heap.json` | 100 cycles: 0.58 MiB after GC |
| A48 | PASS | `docs/evidence/persist-failure.txt`, `docs/evidence/persist-failure-reload.txt` | after chmod 400 on the session file, Pi reports EACCES, stays alive, reload shows only the 1 source that persisted |
| A49 | PASS | `docs/evidence/endpoint-matrix.txt`, `docs/evidence/tui-pi161-status.txt` | same tarball installs and runs on Pi 1.6.1/1.7.0 × pi-ui 0.9.1/0.9.3; `/sources` works on 1.6.1 |
| A50 | PASS | `docs/evidence/install-upgrade-uninstall.txt` | reinstall keeps session hash; uninstall removes package while session remains valid JSON with 10 entries |
| A51 | PASS | reviewer reports in `docs/review-handoff.md` | initial review: 1 blocker/1 high, both fixed; focused re-review: 0 blocker/high, 2 patch mediums fixed, remaining wrapper parity gap fixed |
| A52 | PASS | this file, `docs/compatibility.md`, `bench/report.md`, `docs/evidence/npm-release.txt` | Pi-only profile gates pass; 0.1.4 published with `latest`/`stable`/`next`; full v1.2 MVP including web/GitHub is not claimed |

Scope decision (2026-12-02): the supported profile follows the user-approved Pi-only scope. Web
search, web fetch and GitHub are not available as host tools, so A18–A20 are NOT_APPLICABLE rather
than failures of this extension. Full v1.2 MVP including those sources is not claimed; the Pi-only
profile is acceptance-complete. npm 0.1.4 is published with `latest`, `stable` and `next` tags.
