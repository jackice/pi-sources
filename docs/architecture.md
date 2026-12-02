# Architecture

## Boundaries

```mermaid
flowchart LR
  T[Pi tool_call/tool_result] --> B[bridge + controller]
  B --> D[details['pi-sources'] envelope]
  D --> S[persisted toolResult on branch]
  A[assistant message text] --> P[projection]
  S --> P
  P --> C[counts + records]
  C --> H[HUD]
  C --> V[/sources panel]
```

- `src/core`: pure validation, normalization, reducer and branch projection.
- `src/adapters`: Surf, local document and assistant-link extraction. No I/O in adapters.
- `src/pi`: SDK bridge, read-path binding, config, controller lifecycle.
- `src/ui`: pi-ui-based panel, HUD formatting, open/copy actions and the `/sources` command.
- pi-tool-ui, hashline and pi-shell-compressor are not modified.

## ADRs

**ADR-001 — attach to the real toolResult.** Sources live in
`details["pi-sources"] = {version, observations, omitted?}`. A separate custom entry could bind to
the wrong leaf under parallel execution, so it is not used.

**ADR-002 — persisted branch messages are the source of truth.** The in-memory record map is a
cache. Envelopes are replayed from `toolResult` entries; assistant citations are re-derived from
persisted assistant text. No second persistent copy is written.

**ADR-003 — no private session access.** Only public extension/session APIs are used. Session
JSONL is never rewritten.

**ADR-004 — compaction keeps raw entries on the same branch.** Projection reads the raw branch,
not only the compacted model context. Manual compaction and resume keep old envelopes, but a fork
after compaction copies only the retained post-compaction chain; pre-compaction sources are lost.
That host limitation is recorded as A16 PARTIAL and blocks a stable claim.

## Data contract

```ts
interface SourceEnvelopeV1 {
  version: 1;
  observations: Array<{
    kind: "web" | "github" | "document" | "mcp" | "memory";
    uri: string;
    title?: string;
    evidence: "discovered" | "accessed" | "cited";
    revision?: string;
    locator?: string;
    adapter: string;
  }>;
  omitted?: number;
}
```

Record identity is `sha256([kind, canonicalUri, revision ?? ""])`. Locators merge under one
record. Evidence is a set, so one source can be `accessed+cited`.

## Lifecycle

- `session_start` (TUI) or first relevant event (other modes) loads the controller lazily.
- `tool_call` binds a local read target before execution.
- `tool_result` validates adapters and returns a patched `details`, preserving unknown keys.
- `turn_end` applies the committed tool-result and assistant entries incrementally.
- `session_tree`, `session_compact`, fork/switch/reload call `refresh`; it rebuilds when the last
  projected entry is not on the new chain and applies only the new tail otherwise.
- `session_shutdown` clears widgets, pending reads and pending observations.

## Resource bounds

32 observations per tool, 16 KiB envelope, 2000 branch sources, 16 locators per source, 64 links
per assistant message. Validation is iterative and rejects non-object envelopes. Records accepted
first are stable; existing records keep updating after the branch limit is reached.

## Security

Collection is pure parsing. The only filesystem calls are bounded read-path validation; the only
process calls are explicit user actions (`open`, clipboard) and the Surf wrapper. No DNS, no
network, no telemetry, no background daemon.
