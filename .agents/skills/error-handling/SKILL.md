---
name: error-handling
description: Apply structured error-handling, state-owner recovery, unknown-outcome containment, and empty-catch rules across LCode Renderer, Main, Local/Remote Host, CLI Runtime, and lcode-execd boundaries. Use when designing or reviewing error types, tool failures, RPC/stdio serialization, retries, or cleanup blocks.
---

# LCode Error Handling

Define failures, their authoritative state owners, and what remains safe after failure across LCode's multi-process architecture (`Renderer ↔ Main ↔ Host ↔ CLI stdio ↔ lcode-execd / Remote SSH`).

## 1. Typed, Structured Failures Across Boundaries

- Expected domain and tool failures must carry stable machine discriminants (`CoreErrorType`, `FileSystemErrorCode`, `ExecutionFailure.type`, or typed `ToolHandlerFailure` `errorCode`), preserving `cause` when wrapping lower-level Node/OS/SDK errors.
- **Never route recovery or UI state by regex-matching human display messages.** Transport structured codes across `packages/shared/src/lcode-protocol/` and `ProjectNative` RPC boundaries.
- Report **orthogonal subprocess outcomes independently**: a child process can time out (`timedOut: true`) AND exit with `exitCode === 0` after trapping `SIGTERM`. Never nest timeout or cancellation checks inside `if (exitCode !== 0)`.

## 2. State-Owner Recovery & `outcome_unknown` Containment

- Catching an exception stops stack unwinding; it does **not** undo state mutations. Only the state's authoritative owner can establish safe continuation. Logging alone is not recovery.
- **Dispatch vs. observation boundary:** For mutating operations (`Bash`, `BashBatch`, `Git`, remote RPC), fallback/retry is legal **only** when non-dispatch is proven before bytes enter the transport. Once dispatched, transport drops or malformed replies must settle as `outcome_unknown`—never auto-replay non-idempotent commands or claim rollback without proof.

## 3. Strict Empty-`catch` Contract (`verify-empty-catch`)

Enforced by `node scripts/verify/verify-empty-catch.mjs` in `pnpm verify:gates`:

1. **Single-statement `try`:** An empty `catch` may wrap **at most one syntactic statement** in its `try` block. Wrapping multiple statements hides `TypeError`s and silently skips later statements when an early statement throws.
2. **Named binding:** Name the expected discarded failure (`catch (_cleanupIgnored)`), never `catch {}` or `catch (_)`.
3. **Explicit rationale comment:** State inside the `catch` block why discarding that failure leaves owner state valid (e.g., `// Temp directory already removed during concurrent shutdown.`).
4. When only specific error codes are ignorable (such as `ENOENT`), inspect `(error as NodeJS.ErrnoException).code !== "ENOENT"` and rethrow everything else.

## 4. Actionable User & Model Reports

- Model-facing recoverable tool errors state what failed, whether side effects may have occurred, and the concrete next action (e.g., re-read target file, narrow search path, or inspect disk state).
- User-facing errors route through localized dictionaries (`packages/ui`) without leaking credentials, internal endpoints, or raw stack traces.
