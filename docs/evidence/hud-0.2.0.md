# HUD 0.2.0 evidence

Date: 2026-12-10. Platform: macOS 25.6.0 (arm64), Node 25.9.0, pnpm 11.17.0, tmux 3.8.
Candidate: `@jackice/pi-sources` 0.2.0 tarball `jackice-pi-sources-0.2.0.tgz`.
Its final SHA-256 is recorded in `bench/raw/release-sha.txt` so this documented candidate can be
identified without changing the tarball. Installed with npm into an isolated prefix; Pi loaded it
from a local package declaration.
No user agent/session directories were used.

## Environment facts

| Item | Value |
|---|---|
| Pi binaries | 1.6.1, 1.7.0, 1.8.0 (separate installs, `--version` checked) |
| pi-ui resolved | 0.10.0 from the installed candidate |
| Terminal | tmux 3.8 isolated servers, `TERM=xterm-256color` |
| Font | JetBrainsMonoNL Nerd Font; `fc-query` lists U+F02D; `displayWidth("\u{F02D}")` = 1 |
| Theme baseline | Catppuccin Mocha (dark) and Pi built-in `light` for switching |

## H0 host probe

Temporary extension, same widget key, Pi 1.8.0:

- factory called once; in-place counter update rendered at the same width without a second factory;
- theme switch triggered `invalidate()` twice and a re-render from the current theme proxy;
- resize produced `render(20)` then `render(120)` without re-registering;
- clearing called `dispose()` exactly once;
- text began in column 2 (one leading pad column), matching the old array widget inset.

The temporary probe was deleted; these results motivated the production binding.

## Repository checks (final candidate)

| Check | Result |
|---|---|
| `pnpm typecheck` | PASS |
| `pnpm lint` | PASS (pre-existing warnings only) |
| `pnpm test` | PASS, 99 tests |
| `pnpm build` | PASS |
| `pnpm test:integration` | PASS, 1 real-session test |
| `pnpm test:compat` with `PI_SOURCES_TEST_HASHLINE_ENTRY` / `PI_SOURCES_TEST_TOOL_UI_ENTRY` | PASS, both load orders; missing env fails immediately |
| `pnpm bench` | PASS, same thresholds as 0.1.5 |
| `pnpm bench:heap` | PASS, projection 0.659 MiB, cycles 0.554 MiB |
| `pnpm bench:startup` | PASS, A42 P95 delta 16.878 ms ≤ 30 ms |
| `pnpm bench:hud` | uncached P95 2.875/1.25/1.042 µs at 20/80/120 columns; cached 0 layouts / 0 re-renders per 1000 calls |

## PTY matrix (`pnpm test:hud:pty`, Pi 1.8.0, installed tarball)

Fixture: two read sources, unique 2, accessed 2, linked 0.

| Width | Observed HUD line | Color |
|---|---|---|
| 120 | `[book] Sources 2 │ 2 accessed · 0 linked` | yes |
| 25 | `[book] Sources 2 │ A:2 · L:0` | yes |
| 20 | `[book] Sources 2` | yes |
| 13 | `[book] Sources 2` | yes |
| 12 | `Sources 2` | text default |
| 5 | `S:2` | text default |
| 4 | no HUD row | — |
| 120 restored | `[book] Sources 2 │ 2 accessed · 0 linked` | yes |
| `/sources status` | `Sources: 2 unique` | — |
| `hudIcons: false`, 120 | `Sources 2 \| 2 accessed / 0 linked` | yes |
| `hudIcons: false`, 23 | `Sources 2 \| A:2 / L:0` | yes |
| `hudIcons: false`, 20 | `Sources 2` | text default |
| empty branch | no HUD row | — |

`[book]` is the single-column U+F02D glyph shown by the terminal.

## Same-width theme switch

Pi 1.8.0 probe changed to built-in `light` while the HUD stayed visible. Text and width were
unchanged; only foreground escapes changed, for example dark
`\x1b[38;5;5m` / `\x1b[2m` versus light `\x1b[38;2;116;89;180m` / `\x1b[38;2;103;113;118m`.
No background escape appeared.

## Pi version matrix (same tarball)

| Version | 120 columns | 25 columns | Theme switch |
|---|---|---|---|
| 1.8.0 | full | compact | PASS (PTY + probe) |
| 1.7.0 | full | compact | PASS |
| 1.6.1 | full | compact | PASS |

## Coexistence

With the candidate plus `@jackice/pi-prompt` and `@jackice/pi-session-todo` in an isolated agent
directory, the HUD remained one row above the prompt and did not add blank rows. No active TODO
list was present, so the TODO tree coexistence case is only partially exercised.

## Remaining release gates

- Ghostty + transparent Catppuccin screenshots (old/new, compact, identity, ASCII, no sources,
  Prompt/Todo same screen) were not captured; PTY text frames are not screenshots.
- Upgrade/uninstall smoke in a user-like fixture and the H4 independent reviewer sign-off are
  still pending.
- No push, tag or publish was performed.
