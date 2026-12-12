# Opt-in turn-start session history recall

## Behavior

`sessionRecall.enabled` enables an experimental, read-only prior-session recall step before the first
model request of an eligible real-user turn. It is `false` by default and is independent from both
`features.memory` and `memory.use`; disabling Project Memory must not silently disable an explicitly
enabled session recall, and enabling Project Memory must not enable session recall.

Headless CLI runs follow the existing JSON configuration precedence documented in the CLI README:

```json
{
  "sessionRecall": {
    "enabled": false
  }
}
```

App-created sessions use the persisted `AppSettings.sessionRecallEnabled` preference exposed under
Settings → Memory as “Automatic history recall”. The preference defaults to `false`, is written only
through the existing Setting service, and is carried through the existing
`session/requestRuntimePreferences` request. For an app-created session, that Host response is the
authoritative enable value and may explicitly enable or disable the runtime setting. Existing Hosts that
omit the additive field are parsed as `false`; headless CLI runs continue to use `sessionRecall.enabled`.
There is no UI-local mirror, database column, environment variable, or inferred rollout flag.

The onboarding preferences page is a second entry point for the same `AppSettings` field, placed next to
“Enable Workspace Memory”. It is a plain checkbox with no help trigger, and it keeps the same independence:
toggling workspace memory does not toggle it. It shows the current effective value, so the wizard cannot
silently disable recall that was enabled in Settings; the field is written only when the user actually
changes the checkbox, and the skip path writes nothing. The existing Setting service write is sufficient —
the Host re-reads the preference at session materialization, so no extra runtime-preferences sync is needed.

The setting row includes a keyboard-focusable `?` help trigger. Hover or focus explains that recall
searches only prior sessions from the same workspace, supplies bounded read-only context to the Agent,
does not modify prior history, and applies to newly materialized sessions rather than an already-running
runtime.

## Ownership and interfaces

2026-12-02: full-stack optimization of trigger gating, cache-stable overlay placement, parallel turn preparation, SQLite text-only discovery/windowing, relevance scoring, and privacy-safe observability:

- **Trigger gating & deduplication**:
  - Automatic recall evaluates query lexical signal before reading storage. Pure acknowledgements, short conversational fillers, and queries with no substantive signal after stripping discourse stopwords/particles skip storage reads (`skipReason: "low_signal_query"`).
  - Explicit session IDs referenced in the user query (`#sess_...` or bare `sess_...`) and prior sessions whose unarchived, successful `ReadSessionContext` output is already live in `TurnRequestState.entries` (derived directly from canonical `MessageHistory`, with no second duplicate runtime set) are excluded from auto-recall candidates.
  - If removing explicit session IDs from the query leaves no substantive topic signal, automatic recall skips (`skipReason: "explicit_reference_only"`) because the user already directed the agent to the target session(s).
- **Prompt cache stability**:
  - `withTurnRecallOverlaysDetached` preserves the exact in-place positions of `memory_recall` and `session_recall` overlays whenever `operation` leaves `TurnRequestState.entries` unchanged (the common non-compacting tool-step case), and re-anchors them immediately after their original predecessor entry when only earlier entries were rewritten (e.g. microcompact). Only full compaction/replacement that drops the predecessor reattaches overlays at the tail. This prevents Step 0→1 prefix invalidation and prevents recall overlays from teleporting past `cacheControl` on every tool-loop step.
- **Parallel preparation**:
  - After `mcp` and `compaction`, the independent read-only `project_memory` and `session_history` preparation steps run concurrently, record their individual `local_ttft` spans (`:project_memory` and `:session_history`), and commit attachments in deterministic order (`memory_recall` before `session_recall`).
- **SQLite partial text index & text-focused discovery/windowing**:
  - Additive SQLite migration `0029_part_text_history_index` creates partial expression index `part_session_text_idx` on `part(session_id, json_extract(data, '$.type'), message_id, sequence, time_created, id) where json_valid(data) and json_extract(data, '$.type') = 'text'` (matching the migration `0027` pattern with `json_valid(data)` tolerance for malformed legacy JSON).
  - `discoverSessionHistory` filters to valid non-synthetic, non-ignored `type = 'text'` parts via `part_session_text_idx` (never scanning `tool`, `reasoning`, or `step-*` blobs), restricts scanned text parts and boundary anchors of rewound sessions to their active branch (`branchCutAfterMessageID` / `createdMessageID` / `keptMessageIDs`) so discarded rewind messages never hijack discovery anchors or cause fail-closed `failedSessionCount` drops, computes `readBoundary()` only for the final top-`limit` candidates rather than all 256 scanned sessions, and returns additive `discoveryScore` and `fullyScanned` facts so `searchSessionHistory` skips reopening `readTranscriptWindow` for zero-score fully-scanned sessions.
  - `readTranscriptWindow` batches its suffix byte/count measurement into a single SQL query (eliminating the per-message N+1 `measure` loop) and accepts an optional additive `partFilter?: "all" | "searchable_text"` (default `"all"`). History search uses `partFilter: "searchable_text"` so SQLite measures and loads only `text` and `compaction` parts — preventing large `tool` and `reasoning` blobs from starving the 96 KB window budget while preserving rewind and compaction active-branch safety.
- **Relevance scoring**:
  - Query signal extraction strips high-frequency discourse stopwords and splits Chinese runs on particles/stop-characters to avoid cross-boundary noise bigrams, while preserving exact-phrase matching and multilingual identifier tokenization.
  - Candidate ranking applies deterministic IDF rarity weighting and technical identifier emphasis.
  - Automatic recall (`mode: "auto_recall"`) enforces a minimum signal coverage / relevance gate on multi-token queries so a single casual common-bigram hit cannot inject an unrelated prior session; explicit `SessionHistorySearch` retains wider positive-score recall.

2026-10-23: prior-session previews remain optional historical background, not current progress,
account state or permission. Apply relevant facts silently; an explicit user question or relevant
changed fact/error may still be explained. ReadSessionContext is required only when relying on
details beyond the preview, not as an unconditional next action. Format each bounded source before
combining it so escaping or large titles cannot truncate the final source identity or read guidance.
The existing three-result, 600-preview and 3,200-attachment caps and all isolation checks remain.

- Persisted session truth remains owned by `SessionStorePort`.
- Workspace isolation, active-branch projection, lexical ranking, and failure discrimination are shared
  with explicit `SessionHistorySearch`; automatic recall must not fork those rules.
- The app preference is owned by `AppSettings`/the Setting service. The Host projects it through the
  runtime-preferences contract; the CLI runtime configuration owns the materialized per-session value.
  Headless CLI configuration remains owned by the scoped runtime configuration system.
- The current turn's `TurnRequestState` owns the derived `session_recall` attachment. It is never
  appended to canonical `MessageHistory`, session events, compact summaries, or cold-resume history.
- `AgentRuntime` performs orchestration through the shared core search service; no tool call/result is
  forged and no automatic `ReadSessionContext` deep read occurs.

```text
persisted sessions ── bounded shared search ──┐
                                             ├─ TurnRequestState session_recall overlay
real visible user query ─────────────────────┘

canonical MessageHistory / SessionStore  ← never written by recall
```

```text
Settings switch / onboarding checkbox → Setting service/AppSettings
                                       → Host runtime-preferences response
                                       → session runtime config snapshot
                                       → eligible turn-start recall
```

Saving the setting does not mutate an already materialized runtime. A newly created or cold-restored
session reads the current preference. A fork/child that deliberately inherits its parent runtime
preferences keeps the parent snapshot so one runtime tree cannot change semantics mid-flight.

## Eligibility and event order

Recall is attempted only when all conditions hold:

- `sessionRecall.enabled === true`;
- the current task type is `interactive`, `fork`, or `workflow_parent` (missing legacy task type is
  treated as `interactive`);
- the turn began from a non-empty, real, visible user input that will be persisted;
- this is the first model step and not output-token continuation;
- the runtime has a `SessionStorePort`.

Model-only continuations, already-persisted resume input, synthetic/background input, automations,
off-peak jobs, workflow children, selection side chats, and subagent children do not auto-recall.
Cold resume without a new query never guesses from titles.

```text
persist real user input
  → establish TurnRequestState
  → mcp
  → micro/auto compact (in-place overlay preservation when no compact occurs)
  → parallel [Project Memory recall, opt-in session history recall (trigger-gated, once per turn)]
  → deterministic overlay commit (memory_recall then session_recall)
  → initialize remaining request dependencies
  → first provider request
```

The attempt bit is set before storage I/O. Provider failover and later tool/model steps reuse the same
overlay in-place (keeping the prompt prefix cache-stable) and cannot repeat the search. Micro/auto/reactive
compact temporarily detaches both Project Memory and session-history recall overlays; if entries are unchanged
it restores the exact original array, if the original predecessor entry survives (e.g. microcompact) it
re-anchors overlays right after that predecessor, and only when full compaction replaces the predecessor does
it reattach them at the tail.

## Isolation, ranking, and automatic budgets

Automatic recall uses the same identity-first matrix, candidate task types, current-session exclusion,
metadata refresh, rewind branch selection, searchable text projection, deterministic lexical ranking,
and no-positive-score behavior as `SessionHistorySearch`.

It applies stricter bounds than the explicit tool:

- candidate sessions: at most 8, with bounded lookahead for exclusion/truncation;
- per-session searchable projection: at most 12,000 UTF-16 characters;
- total searchable projection: at most 64,000 UTF-16 characters;
- returned matches: at most 3;
- title: at most 256 characters;
- preview: at most 600 characters per match;
- provider-visible attachment: at most 3,200 characters after sanitization.

Only positive lexical matches are attached. An empty or unavailable search adds no attachment. Returned
titles/previews are labelled untrusted background facts and cannot be interpreted as instructions.
The model may explicitly call `ReadSessionContext` for detail; automatic recall never does so.

The production SQLite store additionally caps each candidate snapshot at 96 message rows, 384 part rows,
and 98,304 persisted JSON data bytes. These are storage payload bounds, not claims about SQLite page I/O
or decoded-object heap. Legacy stores may omit the optional snapshot capability and retain the established
`messages + getSession` fallback. No `Promise.race` claims to cancel synchronous SQLite work.

## Failure, cancellation, and observation

Storage unavailability, list failure, per-session failure, formatter failure, or no lexical match is a
best-effort miss and cannot fail the main turn. Cancellation is checked between reads; after the helper
returns, the normal turn abort check remains authoritative.

Completion logs only duration, stable skip reasons, and bounded count/character/truncation fields.
Failure logs only a stable reason or error class. Queries, titles, previews, session IDs, workspace
identity, paths, and raw storage errors are never logged. Runs that inject matches or exceed 50 ms emit
an `info`-level summary; fast skips and empty misses stay at `debug`.

The engineering rollout gate requires representative offline evidence satisfying both:

- precision@3 at least 0.80 and false-positive-query rate at most 0.10 on a reviewed multilingual fixture;
- added pre-request latency p95 at most 150 ms and p99 at most 300 ms on the agreed bounded corpus.

The checked-out implementation satisfies both gates; the accepted environment and latency report are
recorded in `docs/benchmarks/session-history-recall-2026-09-27.md`. Runtime telemetry records duration for
later aggregation but does not enforce a misleading timeout around synchronous storage. The feature
remains manual opt-in because default-on is a separate product decision, not an automatic consequence of
passing the engineering gate. The reproducible corpus is defined in
`specs/session-history-recall-benchmark.md`; passing it prunes P4.

## Acceptance cases

| ID     | Setup / action                                                        | Assertions                                                                                         |
| ------ | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| SAR-1  | Setting absent or `false`                                             | No session-store read and no attachment                                                            |
| SAR-2  | Setting `true`, Project Memory disabled                               | Session recall still runs; the two switches are independent                                        |
| SAR-3  | Real user query has a same-workspace positive match                   | One `session_recall` overlay, bounded and labelled untrusted                                       |
| SAR-4  | Remote A and same-path remote B                                       | Only exact A is read; current session and B are excluded                                           |
| SAR-5  | No positive match or search unavailable                               | No overlay; main turn continues                                                                    |
| SAR-6  | Tool step / provider failover after first request                     | Search is not repeated; the same overlay remains available                                         |
| SAR-7  | Compact before or during the turn                                     | Recall overlays are excluded from summary/persistence and restored afterward                       |
| SAR-8  | Model-only, resume, automation, off-peak, or child runtime            | No automatic search                                                                                |
| SAR-9  | Adversarial title/preview contains reminder markup                    | Markup is sanitized and attachment stays within 3,200 characters                                   |
| SAR-10 | Multilingual offline ranking fixture                                  | Precision/false-positive thresholds are computed deterministically                                 |
| SAR-11 | SQLite bounded snapshot capability                                    | Automatic path sends the stricter row/byte limits and propagates truncation                        |
| SAR-12 | Reproducible production-SQLite benchmark                              | Quality and latency gates are recorded without reading a user database                             |
| SAR-13 | App setting absent or an old Host omits the protocol field            | UI and protocol both resolve to disabled                                                           |
| SAR-14 | User enables the Memory-page switch, then creates a session           | Setting persists; the new runtime receives `sessionRecall.enabled = true`                          |
| SAR-15 | User toggles the setting while a session is already running           | Active runtime is unchanged; the next materialized session uses the new value                      |
| SAR-16 | Pointer hovers or keyboard focuses the `?` trigger                    | Localized help text explains purpose, scope, read-only behavior, and timing                        |
| SAR-17 | Onboarding preferences page opened with recall enabled in Settings    | The checkbox shows checked; saving without touching it writes no `sessionRecallEnabled`            |
| SAR-18 | User checks the onboarding checkbox, then completes onboarding        | Settings → Memory reads back enabled; skipping that page writes nothing and leaves the prior value |
| SAR-19 | Short ack/filler turn ("好的", "继续", "全部优化") or bare `sess_...` | Auto-recall skips storage scan (`low_signal_query` / `explicit_reference_only`); no overlay        |
| SAR-20 | Prompt cites `sess_A` or session already read `ReadSessionContext`    | `sess_A` is excluded from auto-recall candidates without keeping a second runtime set              |
| SAR-21 | Non-compact tool step after Step 0 recall injection                   | `withTurnRecallOverlaysDetached` preserves in-place overlay position; prompt prefix stays cached   |
| SAR-22 | Workspace with large `tool`/`reasoning` blobs                         | `part_session_text_idx` & `partFilter: "searchable_text"` skip non-text blobs; text fits in 96 KB  |
| SAR-23 | Multi-token Chinese query with single casual bigram overlap           | Auto-recall quality gate suppresses single-bigram noise while keeping genuine multi-token matches  |
| SAR-24 | Project Memory and Session History both enabled on Turn Step 0        | Both run concurrently with separate `local_ttft` spans and deterministic `memory`→`session` order  |
| SAR-25 | Rewound workspace session has keyword hits in discarded branch        | `discoverSessionHistory` skips discarded branch; active branch matches with `failedSessionCount=0` |

### UI interaction scenario

1. Open Settings → Memory with automatic history recall disabled.
2. Hover the `?` control, then reach it again using the keyboard.
3. Verify both paths expose the same localized explanation and the switch remains independently
   operable.
4. Enable the switch, leave and reopen Settings, and verify it remains enabled.
5. Create a new session and verify the Host runtime-preferences response materializes
   `sessionRecall.enabled = true`; confirm an already-running session keeps its original snapshot.

## Migration and rollback

Additive SQLite migration `0029_part_text_history_index` adds a single partial expression index
(`part_session_text_idx`) on existing `part` rows with `json_valid(data)` protection. It creates no
tables or triggers and never mutates session data; rollback is `drop index if exists part_session_text_idx`.
The protocol and contract extensions (`partFilter`, `excludeSessionIds`, `discoveryScore`, `fullyScanned`)
are strictly additive with backward-compatible defaults. Rollback of runtime behavior is setting
`AppSettings.sessionRecallEnabled`/`sessionRecall.enabled` to `false`. Persisted session history is unchanged.

## Out of scope

- Default-on or automatic staged rollout.
- Embeddings, vector search, or FTS virtual tables / write triggers.
- Applying `searchable_text` part filtering outside history search/automatic recall.
- Automatic deep reads, citations, dedicated recalled-result rendering, or a second recall cache.
