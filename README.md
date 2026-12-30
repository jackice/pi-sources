# @jackice/pi-sources

Show the sources a Pi session actually accessed or cited, using only persisted branch entries.
No model-facing tool, no extra model request, no background network access.

## Status

0.1.0 stable release for the Pi-only profile, verified on Pi 1.6.1/1.7.0 and pi-ui 0.9.1/0.9.3.
Stock Pi has no web-search, fetch or GitHub tool, so those sources are outside the supported
profile rather than a defect of this extension. See [`docs/acceptance.md`](docs/acceptance.md) for
the exact matrix. Full v1.2 MVP including those sources is not claimed.

## Install

```bash
pnpm build
pi -e ./dist/index.js
```

For normal use add the package to Pi's settings:

```bash
pi install npm:@jackice/pi-sources@stable
```

## What is collected

| Source | Collector | Evidence |
|---|---|---|
| Surf reads through `pi-sources-surf` | `bash` tool result parsing | `accessed` when the page is ready and non-empty |
| Surf location through `pi-sources-surf locate` | `bash` tool result parsing | `discovered` |
| Local Markdown read by Pi's `read` tool | pre-read path binding + post-read identity check | `accessed` |
| Explicit Markdown links in committed assistant text | Markdown AST, code excluded | `cited` |
| User image attachments in persisted user messages | bounded image block hashing + optional `pi-prompt.attachments` custom metadata | `attached` (anonymous fallback when metadata is missing/rejected) |
| Pasted text files from pi-prompt | branch projection of `pi-prompt.pastes` metadata + exact user reference check | `attached`; successful Pi `read` adds `accessed` on the same `file://` document source |

Tool sources are attached to the real `toolResult` as `details["pi-sources"]`; optional media
metadata is stored in the versioned `pi-prompt.attachments` custom entry and never changes the
model-visible prompt. Branch, fork and compaction behavior follows Pi's own session tree.

## Surf wrapper

Pi has no structured Surf tool. The package ships a small explicit wrapper. It runs public Surf
commands (`session.ensure`, `go`, `js`, `page.readiness`) and prints one strict JSON line:

```bash
pi-sources-surf read https://example.com --session my-session
pi-sources-surf locate https://example.com
```

```json
{"piSourcesSurf":1,"ok":true,"data":{"url":"https://example.com/","title":"Example","content":"...","contentStatus":"ready","truncated":false,"tabId":1}}
```

The adapter accepts only a single, shell-free wrapper invocation. Pipes, redirects, command
substitution, multiple commands and raw `surf` calls are ignored. If the final URL is missing,
loopback/private, or the page is a login/challenge/error state, no `accessed` observation is
recorded.

Loopback and private hosts are rejected unless `PI_SOURCES_ALLOW_LOOPBACK=1` is set for local
tests.

## Commands

- `/sources` — interactive TUI list. Tabs filter All/Attached/Accessed/Linked/Discovered, `/` searches,
  Enter opens URL sources and shows details only for attachments, `y` copies, Esc exits search then closes.
  Local pasted files are opened only after re-validating their controlled path and sha256; missing or changed
  files show `File missing` / `File changed` while historical evidence remains.
- `/sources status` — counts, enabled adapters, limits and diagnostics.
- `/sources help` — usage.

Commands and the HUD are registered only in TUI mode. Print/JSON/RPC sessions still collect
records; they never emit UI records.

## HUD

The HUD is one line above the editor and never takes mouse input; `/sources` opens the details.
It registers once per mount and updates in place. The layout is chosen from the full unstyled
text by available width:

| Width budget | With icons (`hudIcons: true`, default) | ASCII (`hudIcons: false`) |
|---|---|---|
| full | `[book] Sources 8 │ 2 attached · 6 accessed · 3 linked` (without attached: old layout) | `Sources 8 \| 2 attached / 6 accessed / 3 linked` |
| compact | `[book] Sources 8 │ T:2 A:6 L:3` (without attached: `A:2 · L:0`) | `Sources 8 \| T:2 A:6 L:3` |
| identity | `[book] Sources 2` | `Sources 2` |
| minimum | `S:2` | `S:2` |

Too narrow for `S:2` hides only the HUD row; widening restores it without re-registering. The book
glyph is accent-colored, `Sources N` is normal text, secondary counts and separators are muted.
`hudIcons: false` emits no private-use glyphs, for terminals without a Nerd Font.

## Configuration

Optional file: `$PI_CODING_AGENT_DIR/pi-sources.json` (default `~/.pi/agent/pi-sources.json`).

```json
{
  "enabled": true,
  "hud": true,
  "hudIcons": true,
  "includeDiscovered": false,
  "adapters": { "surf": true, "document": true },
  "denyHosts": ["internal.example"],
  "maxSources": 2000
}
```

Invalid JSON or values fall back to safe defaults with one TUI warning. `enabled: false` stops new
collection but existing branch sources remain browsable. `hud: false` hides the HUD; `hudIcons:
false` keeps the HUD but uses ASCII. Both are read at startup, so restart Pi after editing.

## Local pasted attachments

`pi-prompt.pastes` version 1 entries are validated strictly (ancestor user message on the current branch, exact
complete reference unit, controlled `<agentDir>/attachments/pastes/<64hex>/<uuid>.md` path, sha256, size and line
counts). The source identity is `kind=document`, `uri=file://...`, no revision; hashes are attachment metadata and
never part of the primary key. A conflicting hash on the same URI is rejected with diagnostics and never becomes
`accessed`. Historical projection does not depend on the file still existing.

A dedicated read channel accepts only exact paths from validated attachments on the current branch. It checks
non-symlink components, regular `.md` files, and bounded sha256 before and after the tool result; any mismatch,
error, or missing result records no `accessed`. Other agentDir files and arbitrary outside-cwd paths remain rejected;
the existing cwd Markdown path rules are unchanged. See
[docs/local-attachment-ui-contract.md](docs/local-attachment-ui-contract.md).

## Privacy and limits

- Only normalized URIs, sanitized titles/locators, revisions and evidence kinds are stored.
- Attachment metadata is read only from `pi-prompt.attachments` and `pi-prompt.pastes` custom entries; historical user images without valid metadata stay as anonymous `attached` sources. Media attachment URIs are never opened with the OS open handler; local file attachments require controlled-path and hash re-validation.
- URLs with userinfo, non-http(s) schemes, sensitive query keys, sensitive fragments, loopback or
  private hosts are rejected before persistence.
- Local reads must stay inside the session cwd, be regular Markdown files, avoid symlink parents
  and secret-looking paths, and keep the same inode/size/mtime across the read.
- Session paste reads additionally require an exact validated `pi-prompt.pastes` attachment record on the
  current branch, a path under the controlled pastes root, and a matching sha256 before and after the read;
  they are hashed asynchronously in bounded chunks and never include arbitrary agentDir files.
- Per-tool envelope: 32 observations, 16 KiB. Per branch: 2000 sources, 16 locators each.
- Titles/locators are stripped of terminal control sequences and bidi overrides.
- The extension cannot sanitize raw tool output that Pi itself persists.
- Local reads are bound before execution and rechecked by path metadata; a same-inode swap between
  Pi opening the file and the post-read check is a residual TOCTOU window (A06 remains partial).

## Limitations

- Web search/fetch and GitHub are outside the supported profile because stock Pi has no such tools.
- Bare URLs in assistant text are not treated as citations; only Markdown links and reference
  links are.
- Opening uses macOS `open` or Linux `xdg-open`; Windows is unsupported and reports a failure.
- The source HUD is TUI-only and does not replace other widgets.

## Uninstall

Remove the package from Pi settings (`pi remove npm:@jackice/pi-sources`) or stop loading the
extension. Session files are not modified; envelopes remain readable by older versions.

## Development

```bash
pnpm lint
pnpm typecheck
pnpm test
RUN_PI_INTEGRATION=1 pnpm test:integration
RUN_PI_COMPAT=1 pnpm test:compat
pnpm bench
pnpm bench:heap
pnpm bench:startup
pnpm bench:hud
# Requires an installed candidate package and a real Pi:
# PI_SOURCES_TEST_PACKAGE_DIR=... PI_SOURCES_TEST_PI_BIN=... PI_SOURCES_TEST_FIXTURE_DIR=... pnpm test:hud:pty
```

See `docs/architecture.md`, `docs/compatibility.md`, `docs/acceptance.md` and `bench/report.md`.
