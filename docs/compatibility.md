# Compatibility

Verified: 2026-12-01 on macOS 25.6.0 (arm64).

## Matrix

| Component | Declared range | Verified endpoint | Notes |
|---|---|---|---|
| Pi SDK/TUI (`@earendil-works/pi-coding-agent`, `pi-tui`) | `^1.7.0` | 1.7.0 | Peer dependencies; only the current 1.x endpoint exists locally |
| `@jackice/pi-ui` | `^0.9.1` | 0.9.1 and 0.9.3 | Regular dependency, used for rendering/sanitize |
| Node.js | `>=22.19.0` | 25.9.0 | Pi's own engine floor |
| Surf CLI | not a package peer | 2.20.0 | Required only for the Surf adapter; Chrome + Surf extension must be running (`surf doctor` OK) |
| OS | macOS primary, Linux for CLI actions | macOS 25.6.0 | Windows open action is copy-only |

Ranges are declared; pi-ui 0.9.1 and 0.9.3 are verified, but only Pi 1.7.0 exists locally, so §8.1
four-combination coverage is not met. `pnpm-lock.yaml` pins the test resolution; the published manifest keeps
semver ranges.

## Verified host capabilities

- `tool_result` patching preserves omitted fields, including unknown `details` keys, and the final
  `toolResult.details` is persisted in the session JSONL.
- `ctx.sessionManager.getBranch()/getEntries()/getLeafId()/getEntry()` expose the committed tree.
- `turn_end` runs after assistant and tool-result entries are persisted; it exposes
  `messageEntryId` and `toolResultEntryIds`.
- `session_start`, `session_tree`, `session_compact`, `session_shutdown` fire for the lifecycle
  transitions used here.
- `ctx.mode` is `tui|rpc|json|print`; `ctx.ui.setWidget`/`custom` only run in TUI.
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

## Unsupported on Pi 1.7.0

Stock Pi 1.7.0 ships `read`, `bash`, `edit`, `write`, `find`, `grep`, `ls` and similar tools. It
has no hosted web-search tool, no fetch/read tool and no GitHub tool. Rather than invent an
unverifiable adapter, `web` and `github` collection is not shipped. Their acceptance cases are
BLOCKED in `docs/acceptance.md`.

## Residual limits

`fork` after compaction copies only the post-compaction retained chain. Envelopes in summarized
history (before `firstKeptEntryId`) are not present in the forked session; A16 records this as a
host limitation, not a supported recovery.

Local read binding validates the target before execution and rechecks inode/size/mtime after the
read. It cannot observe the exact descriptor Pi opened, so a same-inode swap inside that window is
not detected; A06 stays PARTIAL.

## Mode behavior

| Mode | Collection | `/sources` + HUD | Verified output |
|---|---|---|---|
| TUI | yes | registered | only unit render + overlay wiring; no automated PTY run |
| RPC | yes | not registered | command list contains only probe commands; protocol parsed by `RpcClient` |
| JSON | yes | not registered | 15/15 stdout lines valid JSON |
| Print | yes | not registered | plain assistant text, exit 0 |
| Ephemeral (`--no-session`) | in-process only | TUI only | probe saw read + Surf observations; no session file |
