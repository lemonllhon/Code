---
name: code-review
description: Perform rigorous architectural, lifecycle, concurrency, security, and dual-delivery code reviews in LCode. Use when reviewing diffs, PRs, or multi-slice implementations before commit/release to catch P0 ownership, teardown, workspaceIdentity, or protocol bugs.
---

# LCode Architectural & Lifecycle Code Review

Prioritize one substantiated correctness, lifecycle, security, or boundary blocker over a list of cosmetic nits.

## 1. Read Owning Specs Before Reading the Diff

Never judge a diff from memory alone. Map changed paths to:

- Root `AGENTS.md`, `DESIGN.md` (for UI), `CONTEXT.md` (for plugin store), and `architecture-policy.yaml` (`pnpm architecture:context <module-id>`).
- Owning behavior specs in `specs/*.md`.

## 2. High-Severity LCode Audit Checklist

1. **Single Authoritative Owner & Lease Fencing:** Verify no second accepted queue, parallel cache, or renderer-owned server truth was introduced. Confirm `owner/lease`, attachment generation, and stale-run fencing still reject late completions after session switch or reconnect.
2. **Workspace Identity Isolation:** Ensure deduplication, caching, routing, persistence, and background tasks key on `workspaceIdentity?.trim() || workspacePath`, using `workspacePath` strictly for target filesystem/Git/display operations and preserving `remoteSessionId` across remote hops.
3. **Dual Delivery Parity (`desktop-continuous` vs. `web-remote-replayable`):** Confirm live streaming events and snapshot + gap-repair recovery project from the exact same authoritative event/state owner, and that reconnecting or expanding historical cards never re-dispatches commands or tools.
4. **Lifecycle, Locking & Quiescent Teardown:** Check for unreversed subscriptions/timers, non-LIFO cleanup under partial-init failure, cleanup dependencies disposed before in-flight consumers settle, unawaited child-process tree kills or stdout/stderr stream flushes, `outcome_unknown` handling after transport write begins, and **never blocking on network or IPC while holding a lock needed by readers**.
5. **Model, Credential & Error Boundaries:** Trace every denial path (`PermissionService`, `readFileState`, `writable_paths`, `path-policy.ts`) against alternate callers, symlinks, and multibyte byte limits. Confirm remote fetches strip host credentials (`Cookie`, `Authorization`, `Proxy-Authorization`, `x-api-key`) across origins; confirm failed reads/probes report **`unknown`** rather than silently collapsing to `missing` or `expired`; confirm model-visible additions are reconstructable on cold resume and preserve KV-Cache prefix stability.
6. **Sibling Completeness, Test Strength & Gates:** Verify every fix reaches every sibling (Windows/macOS/Linux, Desktop continuous + Web replayable, stream + non-stream, sync + async); verify tests bind `127.0.0.1:0`, synchronize on generation/events without `sleep`, fail on the unpatched bug (Red-to-Green), carry upstream licenses for third-party fixtures, and pass `pnpm verify:pre-push` (`verify:gates`, `lint`, `architecture:check --changed`) plus `pnpm typecheck`.
