# Changelog

## 0.4.4 — 2026-12-31

- Use native canonical paths when classifying controlled paste reads so case-insensitive filesystem aliases cannot bypass the attachment channel; reject current/inherited session-hash store-shaped aliases even inside a frozen workspace root.
- Record the projected tip on `SourcesState` and fall back to a full rebuild when callers supply a cursor that does not match the previous state, preventing cross-branch incremental leakage.
- Parse fork session fallback filenames from the first underscore so session IDs containing underscores inherit attachments when the parent header is unreadable.
- Normalize empty observation revisions to absent and guard registry identity so empty revision envelopes cannot alter a local attachment record.
- Test suite: 163 tests.

## 0.4.3 — 2026-12-31

- Add an initialization readiness boundary so early `refresh` calls cannot cache rejected paste projections or advance the projection cursor before session ownership hashes finish loading; initialization completes with a full projection and records the frozen workspace roots.
- Make `ensureActive` wait for starting sessions instead of returning an uninitialized controller, and make tool read lifecycle events wait for readiness before establishing bindings or evidence.
- Distinguish ordinary workspace paths that match `attachments/pastes/<hash>/<uuid>.md` from actual controlled paste storage using frozen lexical/real workspace roots, while still rejecting alias paths outside the workspace as uncontrolled paste evidence.
- Test suite: 158 tests.

## 0.4.2 — 2026-12-31

- Add a read-operation epoch and branch leaf binding so in-flight paste read bindings and result confirmations are invalidated by `session_tree`, session switches, shutdown, or branch changes; sibling branches sharing a local attachment cannot reuse stale read operations.
- Guard fork session initialization with captured generation/session identity so late parent-session hash reads cannot overwrite the active session's attachment ownership state.
- Share one pure read-result validator between live collection and history projection; controlled paste `accessed` entries now require a successful `read` toolResult with valid content.
- Make historical paste projection deterministic by validating controlled paths and store-shaped URIs without live filesystem realpath checks; correlated historical evidence is unchanged by file renames, deletions, modifications, or symlink creation, while Open still re-validates the current file.
- Test suite: 152 tests.

## 0.4.1 — 2026-12-31

- Require controlled `pasteRoot` document `accessed` envelopes to match an existing `attached` local attachment record on the current branch; ordinary document envelopes can no longer create standalone paste sources, including case-insensitive `FILE:` scheme and symlink-alias paths.
- Bind paste read bindings to the session, invalidate pending bindings on `session_tree`, and require a fresh current-branch leaf plus matching attachment URI and SHA256 after async confirmation and refresh.
- Require successful Pi `read` results to contain valid content blocks; `content: []` and malformed or missing content no longer produce `accessed`, while valid empty or partial text blocks still do.
- Allow percent-encoded `file://` document URIs for raw paths within the 2048-byte path limit (8 KiB encoded URI cap), keeping 2048-byte limits for other URIs and the 16 KiB envelope bound.
- Test suite: 146 tests.

## 0.4.0 — local pasted attachments

- Consume `pi-prompt.pastes` version 1 custom entries with strict schema, ancestor user-message, complete single-block reference, current/inherited session hash, and controlled path validation; project them as `document` sources keyed by canonical `file://` URI without a revision.
- Keep paste reads fail-closed inside the controlled paste root, reject parent-directory symlinks from the trusted agentDir, and verify path identity before and after bounded hashing.
- Read fork parent-session headers with non-blocking regular-file checks and the existing 64 KiB bound, degrading safely for special files.
- Merge successful Pi `read` results as `accessed` on the same source after bounded async sha256 and identity checks; missing, changed, symlinked, or failed reads never add accessed, and hash conflicts reject new attachment evidence.
- Extend `/sources` details and Open behavior for local attachments: show `Local attachment`, size/lines, and attached+accessed evidence; re-validate path and hash before opening and preserve history on `File missing` / `File changed`.

## 0.3.0 — attached media sources

- Project persisted user images as attached sources with anonymous fallback, including GIF, and upgrade them in place with strict `pi-prompt.attachments` metadata. Reject an entire metadata entry when any item fails validation.
- Keep incremental projection identical to cold rebuild, including assistant links mixed with tool results and `maxSources` limits.
- Add the Attached filter and media details in the `/sources` panel, attached HUD counts, and `/sources status` attached totals. Media details do not call OS openers.

## 0.2.2 — unified pi-ui

- Use `@jackice/pi-ui ^0.11.6` so Pi installations keep one UI copy alongside Gate/Subagents, and the HUD renders through the 0.11.6 build.

## 0.2.1 — dependency manifest

- Remove the unused `typebox` peer declaration; runtime imports and HUD behavior are unchanged.

## 0.2.0 — compact sources HUD

- Replace the long `Sources (N) · …` line with a single-line HUD: book icon plus `Sources N`, with
  full, compact, identity and `S:N` layouts selected by available width.
- Add `hudIcons` (default `true`). `false` emits ASCII only, for terminals without a Nerd Font.
- Register the widget once per mount and update it in place; theme changes re-color without
  re-registering, and too-narrow widths hide only the HUD row until the terminal widens.
- Add `pnpm test:hud:pty` (isolated tmux PTY) and `pnpm bench:hud` (uncached/cached render budget).

## 0.1.5 — unified pi-ui

- Use `@jackice/pi-ui ^0.10.0` so Pi installations keep one UI copy alongside Gate/Subagents.

## 0.1.4 — action status

- Successful copy/open no longer adds a persistent `URL copied` / `Opened` row; the design only
  requires a prompt on failure. Failure reasons remain inline in the panel.
- Panel height stays stable after successful actions.

## 0.1.3 — sources panel alignment

- Right-align the status column so `Accessed`/`Linked` sit against the panel border.
- Show compact row labels: document basename, GitHub path, or host+path instead of full URI.
- HUD now always renders `N accessed · M linked`, including zero counts, matching the design.

## 0.1.2 — UI border fix

- Fix the `/sources` overlay top border being two columns shorter than the content, which left
  the top-right corner detached from the right border.
- Add a regression test asserting the top border ends with `╮` and matches the requested width.

## 0.1.1 — docs release

- Fix the published README install command to `pi install npm:@jackice/pi-sources@stable`.
- No runtime code changes; 0.1.0 behavior is unchanged.

## 0.1.0 — stable release

- Verified on Pi 1.6.1/1.7.0 and pi-ui 0.9.1/0.9.3.
- Persisted source envelopes on `toolResult.details["pi-sources"]`, branch-safe projection and
  incremental `turn_end` updates.
- Surf wrapper with URL/title/content attribution, readiness checks and private-host rejection.
- Local Markdown read binding, assistant Markdown citations, `/sources` panel and HUD.
- Privacy limits, 16 KiB envelopes, 2000 sources per branch, open/copy actions.
- Web search, web fetch and GitHub are outside the Pi-only supported profile.

## 0.0.0 — P0 prototype (unpublished)

- Persisted source envelopes on `toolResult.details["pi-sources"]` with branch projection.
- Surf wrapper (`pi-sources-surf`) with URL/title/content attribution and readiness classification.
- Local Markdown read binding with pre-read validation and post-read identity check.
- Assistant Markdown link extraction (explicit links only, code spans/fences excluded).
- `/sources`, HUD, filters, search, open and copy actions (TUI).
- Unit, security, real-session, compatibility and benchmark harnesses.

Not supported on Pi 1.7.0: hosted web search, web fetch and GitHub tools are absent, so those
adapters and their acceptance cases are blocked. See `docs/acceptance.md`.
