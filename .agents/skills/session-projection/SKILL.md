---
name: session-projection
description: Design, extend, or review LCode session event reducers, timeline projections, snapshot builders, and gap-repair recovery across CLI, Host, Desktop continuous streams, and mobile Web replayable sessions. Use when changing session state derivation, cold hydration, or V4 protocol snapshots.
---

# Deterministic Session Projections

Keep recoverable session state pure, bounded, and identical across live streaming (`desktop-continuous`) and reconnect/cold recovery (`web-remote-replayable`).

## 1. Pure, Synchronous, Reference-Stable Folds

- `init` and `apply`/reducer transitions must be **100% synchronous and deterministic**: zero filesystem/network I/O, zero wall-clock `Date.now()` dependencies, and zero side-effect triggers (never re-invoke tools, hooks, or language servers during replay).
- **Preserve object reference identity on unrelated events:** Return the exact previous state/slice reference whenever an event does not change visible projected fields so React/Zustand selectors avoid O(N) cascade re-renders during high-frequency token streaming.

## 2. Bounded Memory & Detached Excerpts

- Prefer fixed-size or sublinear summary projections (`turnOutline`, `taskChangeSummary`, status counters) over retaining raw history-sized delta arrays in memory.
- When projecting short previews or excerpts out of `>= 64 KiB` tool outputs or documents, detach via `unpinV8SlicedString` so V8 `SlicedString` references do not pin multi-MB transient buffers for the session's lifetime.
- Caches over session projections must be discardable and rebuildable without changing observable semantics, and cache misses must never hide unbounded synchronous full-log cold reads on the UI/RPC thread.

## 3. Checkpoint + Suffix Equivalence & Schema Compatibility

- Restoring from a persisted snapshot/checkpoint and replaying its event suffix (`gap repair`) must produce the **exact same state** as replaying the full session log from event 0.
- Treat historical session records as immutable inputs: add new fields as optional with safe defaults on read, verify backward-compatible parsing in `packages/shared/src/lcode-protocol/`, and test both `desktop-continuous` incremental delivery and `web-remote-replayable` cold snapshot restoration in every projection change.
