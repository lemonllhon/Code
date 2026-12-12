# Systematic Edit Recovery & Multi-Edit Diagnostics

## Background

Analysis of real sessions (`db.sqlite`) showed that `Edit` failures with `old_string_not_found` frequently occur on single-line edits (e.g. wrong version number, trailing punctuation mismatch) and in multi-edit sequences. Previously:

1. `old_string_not_found` evicted all `readFileState` entries for the file, causing an immediate corrected `Edit` to fail a second time with `FILE_NOT_READ` even though the file had not changed on disk.
2. Single-line `old_string` mismatches skipped anchor localization completely, forcing extra `Search` + `Read` turns.
3. Batch `additional_edits` stopped at the first failing item, hiding later mismatches until subsequent turns.
4. Verbose LLM recovery instructions (`Recovery [old_string_not_found]: ...`) were concatenated directly into `ToolHandlerFailure.message`, leaking prompt text into UI tool cards and `tool_usage.error_message`.

## Ownership & State Boundaries

### 1. Read State Ownership (`read-file-state.ts`, `read-file-state-hydrator.ts`, `edit-read-recovery.ts`)

- **Single owner**: `ReadFileStateMap` (per workspace key) owns both edit version authorization and `Read` unchanged-dedupe state (`needsContentReplay`).
- **State transition rules**:

```text
Edit failure
  ├─ missing_read / partial_read / stale_read
  │    -> evict all same-file entries (invalidateReadFileState)
  │    -> subsequent Edit requires fresh Read; resume replays eviction
  └─ old_string_not_found / ambiguous_old_string (disk version already verified unchanged)
       -> preserve version authorization, set needsContentReplay = true on same-file entries
       -> subsequent corrected Edit succeeds in 1 turn without spurious FILE_NOT_READ
       -> if model calls Read anyway, Read returns full text (never file_unchanged)
       -> resume replays needsContentReplay = true
```

### 2. Read-Only Locator & Bounded Inline Recovery Snippet (`edit-recovery-locator.ts`)

- **Single owner**: `edit-recovery-locator.ts` performs pure read-only localization and bounded snippet formatting. It never mutates files or relaxes `findEditMatch` write matching.
- **Localization order**:
  1. Batch staged conflict (`failedIndex > 0` and unique match in original pre-batch content) -> snippet from staged content near that line.
  2. Multi-line exact unique anchor line (`old_string` contains `\n`).
  3. Single-line unique close match:
     - Punctuation-normalized unique line match;
     - Backtick identifier / stable token unique line match with overlap verification;
     - Normalized single-line similarity (score >= 0.65 with unique margin >= 0.12 over runner-up).
- **Snippet boundary**:
  - Emitted **only** when the file is already read-authorized (`old_string_not_found` or `ambiguous_old_string`), never for `missing_read`, `partial_read`, or `stale_read`.
  - Window: `centerLine ± 8` lines, UTF-8 byte cap `2048` bytes, formatted with line numbers (`addReadLineNumbers`).
  - Delivered **only** through `modelMessage` (`result.modelContent`), never through `result.error.message` or logs.

### 3. Batch `additional_edits` All-Item Dry-Run Diagnostics (`edit-replacements.ts`)

- Preserves strict atomicity: any failing replacement aborts the write (file left unchanged).
- When `replacements.length > 1` and an item fails, continues dry-running remaining replacements against staged text to collect `additionalFailures` (reported together in `modelMessage`, capped at 4 items + summary count).
- For `AMBIGUOUS_REPLACE`, reports matching line numbers so the model can disambiguate in one retry.

### 4. Output Channel Separation (`tool/types.ts`, `tool/executor/errors.ts`)

- `ToolHandlerFailure` gains optional `modelMessage?: string`.
- `createErrorResult` uses:
  - `result.error.message` <- `handlerFailure.message` (concise human-readable error for UI, `part.state.error`, `tool_usage.error_message`, and logs; zero recovery prompt text, zero source snippets).
  - `result.modelContent` <- `<tool_use_error>${handlerFailure.modelMessage ?? handlerFailure.message}</tool_use_error>` (delivered to LLM live and persisted in `part.state.metadata.modelContent` for cold resume).

## Acceptance Scenarios

1. **Same-version retry without extra Read**: After `Read` -> `Edit(old_string_not_found)`, an immediate corrected `Edit` succeeds in 1 turn without `FILE_NOT_READ`; if the model calls `Read` instead, `Read` returns full text (`type: "text"`), not `file_unchanged`.
2. **External change still evicts**: `stale_read` continues to evict `readFileState` and require fresh `Read` before `Edit`.
3. **Single-line close match**: Single-line `old_string` with wrong version or trailing punctuation (`；` vs `。`) locates the unique line and includes a bounded `L ± 8` snippet in `modelContent`, while keeping `error.message` and logs free of source code and `Recovery [...]`.
4. **Ambiguous / distant / repeated lines**: Repeated or non-unique lines do not emit a false anchor or snippet; `AMBIGUOUS_REPLACE` reports matching line numbers.
5. **Batch dry-run diagnostics**: A 3-item `additional_edits` batch where items 2 and 3 both fail reports both failures in one turn while writing nothing to disk.
6. **Channel separation & session hydration**: `result.error.message` is concise (`String to replace not found in file.`), `result.modelContent` contains full recovery guidance, and both `desktop-continuous` and `web-remote-replayable` cold resume preserve `needsContentReplay` and `modelContent`.
