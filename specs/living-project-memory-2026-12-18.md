# Living Project Memory Governance Spec (`U05`)

> Source pin: Magpie `56d88e9e5` (`internal/memory`, `internal/memdistill`) + plugins `memorysql@0.8.5` (`d72b94154`).
> Target: `zcode-full` native Project Memory (`@lcode/contracts`, `@lcode/core`, `@lcode/adapters`, `@lcode/services`, `@lcode/ui`).

## 1. Goals & Ownership

Upgrade LCode's existing Project Memory (`memory-state/` writer-locked journal, `learning/`, `effects.json`, and `MemorySettingsViewer`) into an auditable, undoable, anti-rebound memory system without introducing a second SQLite host or breaking existing `workspaceIdentity` isolation:

1. **Scoped Rejected Memory Ledger (`governance.json`)**:
   - Stored inside the existing per-memory-root sibling state directory (`<memory-state>/governance.json`), mutated exclusively under the existing `writer.lock` mutex.
   - Each rejected entry records `{ id, text, normalized, fileName?, workspaceKey, createdAt }`.
   - `listRejected(workspaceKey)` returns ONLY entries matching the active `workspaceKey` (or `scope:root` inside that isolated root); another project's rejected phrases are NEVER exposed to prompts or filters.
2. **Guarded Paraphrase Blocker (`isParaphraseOfRejected`)**:
   - Deterministic, zero-network filter shared across `@lcode/shared` and `@lcode/core`.
   - Texts with `< 8` stripped alnum/CJK characters compare by exact normalized match.
   - Texts with `>= 8` stripped characters compare Unicode code-point bigram Jaccard similarity `>= 0.6`, guarded by FOUR strict invariants so genuine user corrections or opposite rules are NEVER blocked:
     - **Negation count guard**: Chinese (`不/没/别/勿/未/无/非/莫`) and English (`no/not/never/none/without/don't/doesn't/didn't/won't/can't/cannot/shouldn't/mustn't/avoid/forbid/disable/disabled/prohibit`) negation counts must match.
     - **Ordered numeric token guard**: extracted numeric sequences (`9090` vs `8080`, `v2` vs `v3`) must match in order.
     - **Ordered opposite-word class guard**: language (`中文/英文/日文/韩文`), script (`简体/繁体`), polarity (`开启/允许/enable/always` vs `关闭/禁止/disable/never`), direction (`上传/upload` vs `下载/download`), CRUD (`添加/add` vs `删除/remove/delete`), indent (`tabs/制表符` vs `spaces/空格`), layer (`前端/frontend` vs `后端/backend`), theme (`浅色/light` vs `深色/dark`), execution (`同步/sync` vs `异步/async`), boolean (`true/false`), tracked by first occurrence order (`允许上传禁止下载` != `禁止上传允许下载`).
     - **Unique ASCII word order guard**: common single-occurrence Latin tokens must keep the same relative order (`从D盘复制到E盘` != `从E盘复制到D盘`, `prefer tabs over spaces` != `prefer spaces over tabs`).
   - Enforced in `generateMemoryReviewDraft`: feeds bounded scoped rejected hints (max 40 entries / 3000 chars) into the generation prompt AND deterministically drops generated candidate items whose text matches `isParaphraseOfRejected`.
3. **Memory Entry `locked` Protection**:
   - Persisted in `<memory-state>/governance.json` (`lockedFiles: string[]`) and also recognizes frontmatter `locked: true` on `.md` files.
   - Automatic review (`generateMemoryReviewDraft`, `applyLockedMemoryReview`) and consolidation maintenance (`maintainLockedMemory` `write` / `retire_merged` / `retire_invalid` / `delete_empty`) MUST refuse to overwrite or retire locked files (`stale_write`: `Memory file is locked`).
   - Reversible anytime via `IMemoryService.setMemoryLocked`.
4. **One-Click Consolidation Undo (`undoLastConsolidation`)**:
   - Every committed review batch (`applyReview`) and maintenance operation (`maintain`: `write`, `retire_merged`, `retire_invalid`) records a bounded snapshot in `governance.json` (`lastConsolidation`, max 256 KiB total governance file, grouped by `batchId` / `proposalId`).
   - `undoLastConsolidation` walks operations in reverse:
     - Skips any file that is currently `locked` or whose current SHA-256 hash differs from `op.afterHash` (preserving newer user edits and reporting them in `skippedFiles`).
     - Restores modified/retired files from their captured `beforeContent` (verified against `beforeHash`) and deletes consolidation-created files whose hash still matches `afterHash`.
5. **7-Day / 30-Day Real Recall Effect Summary**:
   - Derived strictly from `<memory-state>/effects.json` (`turns`, `feedback`, `verifications`) — zero synthetic numbers.
   - Exposes `recallTurns7d`, `recallTurns30d`, `injectedCount7d`, `injectedCount30d`, `verifiedPassed7d`, `verifiedFailed7d`, `feedbackRelevant30d`, `feedbackNegative30d`, `dailyRecalls7d` (7 buckets oldest → today), and per-file `recalls7d` / `recalls30d`.
6. **Auxiliary LLM `finish_reason === "length"` Guard**:
   - `review-generation.ts` and `review-verification.ts` already reject `finishReason === "length"` with `MemoryReviewError("output_truncated")`.
   - `runMemoryAgentLoop` (`memory-agent-loop.ts`) MUST likewise throw `MemoryExtractionTruncatedError` on `response.finishReason === "length"` instead of breaking as a normal completion, preventing callers/schedulers from advancing cursors past truncated responses.
7. **Three-Region Tab Layout & Inline Read-Only Preview (`MemorySettingsSection`)**:
   - Top master status bar keeps the workspace memory status pill and master toggle (`TID_SETTINGS_MEMORY_SWITCH`) reachable from every tab.
   - Separates concerns into three tabs in explicit left-to-right order (`策略与存储` | `记忆库` / `召回与治理`) with a subtle divider separating global policy from workspace-scoped views:
     - **`策略与存储` (`settings`, global scope; automatic fallback when memory is disabled or local viewer is unavailable)**: `memoryObservationEnabled` switch (default ON), `memoryStorageLocation` control with copy/conflict feedback, `sessionRecallEnabled` switch with help tooltip, and `composerPredictionsEnabled` switch.
     - **Shared Workspace Context Bar (`MemoryWorkspaceContextBar`, visible and stationary across `记忆库` & `召回与治理`, hidden on `策略与存储`)**: workspace selector (`TID_SETTINGS_MEMORY_SCOPE_TRIGGER`), file count (`TID_SETTINGS_MEMORY_COUNT`), storage source & tail-preserving middle-ellipsis path (`TID_SETTINGS_MEMORY_STORAGE_SOURCE`, full absolute path in Tooltip and DOM text), copy-path button, and refresh button (`TID_SETTINGS_MEMORY_REFRESH`).
     - **`记忆库` (`library`, default active tab when `memoryEnabled && projectMemoryViewerAvailable`)**: single compact toolbar combining quick filter chips (`all` / `locked` / `recalled` in last 7 days) and search input, followed immediately by a responsive master-detail split (`grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]`) with file list on the left and inline read-only Markdown preview (`TID_SETTINGS_MEMORY_PREVIEW`, loaded via `IMemoryService.readProjectMemoryFile` with request-id stale-response cancellation) plus lock / reject / external editor actions on the right.
     - **`召回与治理` (`governance`, compact `7d · N` badge shown only when `> 0`)**: observation-paused notice with one-click re-enable when `memoryObservationEnabled === false`, 4 KPI summary cards (7d recall, 30d total, verification & feedback, governance protection), 7-day real recall bar chart with `undoLastConsolidation`, top recalled files ranking (clicking jumps to `记忆库` and selects that file), and the workspace-scoped anti-rebound rejected ledger.
   - All controls use `DESIGN.md` semantic color tokens and `text-ui-*` scale, support all shipped themes, and fit 390px mobile viewports without horizontal overflow.

## 2. State Ownership & Sequence

```mermaid
sequenceDiagram
  participant UI as MemorySettingsViewer / GovernancePanel
  participant SVC as MemoryService (Host)
  participant FS as memory-state/governance.json & effects.json
  participant CORE as MemoryReview / MemoryAgentLoop

  UI->>SVC: getWorkspaceGovernance / setMemoryLocked / rejectMemoryEntry / undoLastConsolidation
  SVC->>FS: withFileLock(writer) read/mutate governance.json & read effects.json
  CORE->>FS: listRejected(workspaceKey) + listLockedFiles()
  CORE->>CORE: filter candidates with isParaphraseOfRejected + locked guard
  CORE->>FS: applyReview / maintain (refuses locked; records lastConsolidation)
```

## 3. Acceptance Scenarios

1. Paraphrase guard blocks close Chinese & English paraphrases (`Jaccard >= 0.6`), while allowing negation flips, port/number changes, opposite-word swaps, and reversed ASCII argument orders (`从D盘复制到E盘` vs `从E盘复制到D盘`).
2. Rejected entries stored under workspace A are never returned for workspace B (`workspaceKey` isolation).
3. Locking a memory file blocks both `applyReview` and `maintain` (`write`/`retire_merged`/`retire_invalid`), and unlocking re-enables mutations.
4. `undoLastConsolidation` restores modified/retired files, removes consolidation-created files, and skips files that were subsequently edited or locked by the user without clobbering user changes.
5. `runMemoryAgentLoop` throws on `finishReason === "length"` without pretending the extraction succeeded.
6. `MemoryService.getWorkspaceGovernance` aggregates real 7d/30d recall metrics from `effects.json` and renders cleanly in `MemorySettingsViewer` (zh-CN & en-US) without breaking remote/read-only fixtures.
