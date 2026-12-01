# Changelog

## 0.0.0 — P0 prototype

- Persisted source envelopes on `toolResult.details["pi-sources"]` with branch projection.
- Surf wrapper (`pi-sources-surf`) with URL/title/content attribution and readiness classification.
- Local Markdown read binding with pre-read validation and post-read identity check.
- Assistant Markdown link extraction (explicit links only, code spans/fences excluded).
- `/sources`, HUD, filters, search, open and copy actions (TUI).
- Unit, security, real-session, compatibility and benchmark harnesses.

Not supported on Pi 1.7.0: hosted web search, web fetch and GitHub tools are absent, so those
adapters and their acceptance cases are blocked. See `docs/acceptance.md`.
