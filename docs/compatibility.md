# Compatibility

Verified: 2026-12-10 on macOS 25.6.0 (arm64).

## Matrix

| Component | Declared range | Verified endpoint | Notes |
|---|---|---|---|
| Pi SDK/TUI (`@earendil-works/pi-coding-agent`, `pi-tui`) | `^1.6.0` | 1.6.1, 1.7.0 and 1.8.0 | Peer dependencies; HUD factory, resize and theme paths verified on all three |
| `@jackice/pi-ui` | `^0.10.0` | 0.10.0 | Regular dependency, used for rendering/sanitize/width |
| Node.js | `>=22.19.0` | 25.9.0 | Pi's own engine floor |
| Surf CLI | not a package peer | 2.20.0 | Required only for the Surf adapter; Chrome + Surf extension must be running (`surf doctor` OK) |
| OS | macOS primary, Linux for CLI actions | macOS 25.6.0 | Windows open action is copy-only |

The 0.2.0 HUD candidate was verified from one installed tarball on Pi 1.6.1, 1.7.0 and 1.8.0 with
pi-ui 0.10.0. `pnpm-lock.yaml` pins the test resolution; the published manifest keeps semver ranges.

## Verified host capabilities

- `tool_result` patching preserves omitted fields, including unknown `details` keys, and the final
  `toolResult.details` is persisted in the session JSONL.
- `ctx.sessionManager.getBranch()/getEntries()/getLeafId()/getEntry()` expose the committed tree.
- `turn_end` runs after assistant and tool-result entries are persisted; it exposes
  `messageEntryId` and `toolResultEntryIds`.
- `session_start`, `session_tree`, `session_compact`, `session_shutdown` fire for the lifecycle
  transitions used here.
- `ctx.mode` is `tui|rpc|json|print`; `ctx.ui.setWidget`/`custom` only run in TUI.
- `ctx.ui.setWidget(key, (tui, theme) => component)` renders a real component with default
  `aboveEditor` placement. Same-key replacement disposes the previous component; the theme proxy
  identity is stable and `invalidate()` is delivered on theme changes, so colored output can be
  cached per width/model.
- The local Surf CLI returns no final URL from `navigate`/`page.read --json`; the wrapper therefore
  uses one public `js` call to return `{href,title,text}` plus `page.readiness` for state.

## Event/contract evidence

| Check | Command | Evidence |
|---|---|---|
| details persisted, read + Surf | `node scripts/p0/run-p0.mjs --label p0-real2 --scenario sources --extension dist/index.js` | `.p0/evidence-real2/sessions/*.jsonl` |
| branch B excludes Surf, branch A includes it | `node scripts/p0/rpc-driver.mjs .p0/rpc .p0/rpc-work` | `.p0/rpc/rpc-report.json` |
| manual compaction keeps tool-result details | same | `.p0/rpc/rpc-report.json` |
| fork from ancestor excludes later Surf source | same | `.p0/rpc/rpc-report.json` |
| print / JSON / RPC / no-session | `run-p0.mjs --mode json`, `--no-session`, RPC driver | `.p0/json`, `.p0/mem`, `.p0/rpc` |

## HUD evidence (0.2.0)

| Check | Command | Result |
|---|---|---|
| Full/compact/identity/minimum/underflow | `pnpm test:hud:pty` | PASS at W=120/25/20/13/12/5; W=4 draws no HUD row; widening to 120 restores full |
| ASCII (`hudIcons: false`) | same, fixture config | PASS `Sources 2 \| 2 accessed / 0 linked`, `Sources 2 \| A:2 / L:0`, `Sources 2` |
| No sources | same, empty branch | PASS no HUD row |
| Same-width theme switch | `pi` + `ctx.ui.setTheme("light")` probe | PASS text and width unchanged; foreground escapes changed; no background escapes |
| Pi 1.7.0 / 1.6.1 | same installed tarball | PASS factory, repaint, 120→25 resize, light theme |
| Book glyph coverage | `fc-query` on JetBrainsMonoNLNerdFont-Regular | U+F02D present; `displayWidth` reports 1 column |
| Render budget | `pnpm bench:hud` | uncached 20/80/120 P95 3.000/1.250/1.167 µs; cached path 0 layouts, 0 re-renders per 1000 calls |

Full evidence, commands and candidate SHA-256: `docs/evidence/hud-0.2.0.md`. Manual Ghostty +
transparent Catppuccin screenshots remain the release-time human check; this document does not
treat the PTY text frames as screenshots.

## Outside the supported profile

Stock Pi ships `read`, `bash`, `edit`, `write`, `find`, `grep`, `ls` and similar tools, with no
hosted web-search, fetch/read or GitHub tool. Rather than invent an unverifiable adapter, `web`
and `github` collection is not shipped. Their acceptance cases are NOT_APPLICABLE for the Pi-only
supported profile, not failures; full v1.2 MVP including them is not claimed.

## Residual limits

`fork` on the compacted branch copies the raw ancestry, including envelopes before
`firstKeptEntryId`; A16 verifies both read and Surf survive. A fork from an unrelated sibling user
entry correctly excludes sources that are not on that branch.

Local read binding validates the target before execution and rechecks inode/size/mtime after the
read. It cannot observe the exact descriptor Pi opened, so a same-inode swap inside that window is
not detected; A06 stays PARTIAL.

## Mode behavior

| Mode | Collection | `/sources` + HUD | Verified output |
|---|---|---|---|
| TUI | yes | registered | `pnpm test:hud:pty` real Pi PTY: 120/25/20/13/12/5/4-column HUD, ASCII mode, empty session |
| RPC | yes | not registered | command list contains only probe commands; protocol parsed by `RpcClient` |
| JSON | yes | not registered | 15/15 stdout lines valid JSON |
| Print | yes | not registered | plain assistant text, exit 0 |
| Ephemeral (`--no-session`) | in-process only | TUI only | probe saw read + Surf observations; no session file |
