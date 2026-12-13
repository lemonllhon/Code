---
name: speed-up-perf
description: Investigate and optimize LCode runtime, lcode-execd, context compaction, session projection, and Desktop/Web UI performance using reproducible synthetic benchmarks, built artifacts, memory retention checks, and negative controls. Use for latency, CPU, IPC, scrolling/restyle, or memory optimization tasks.
---

# Evidence-Driven Performance Optimization

Turn "make it faster / lighter" requests into reproducible user-path measurements and behavior-preserving fixes.

## 1. Record a Measurement Card Before Coding

Never optimize by intuition alone. Define upfront:

- **User-visible endpoint:** Exact operation and completion boundary (separate CLI/Host fold speed from IPC transport, first browser paint, live-stream responsiveness, and mobile reconnect).
- **Synthetic workload:** Deterministic, reproducible inputs exercising both typical and tail dimensions (e.g., 240+ streaming turns, 4 MB minified lines, 50K-file trees). Never embed private user prompts, paths, or credentials in fixtures.
- **Shipped entry path:** Measure built artifacts (`dist/`, release `lcode-execd`, bundled Desktop/Web assets) under plain Node/Chromium—dev loaders like `tsx` distort startup and CPU profiles.
- **Cold vs. warm & retained memory:** Isolate cold runs in fresh subprocesses/temp dirs; measure both peak RSS/heap and post-GC **retained** memory (watching for V8 `SlicedString` parent retention and unbounded caches).

## 2. High-Leverage LCode Optimization Patterns

- **Pre-IPC bounding:** Trim oversized payloads at the producer (`lcode-execd` Rust VFS/builtins) before JSON serialization across stdio or `ProjectNative` RPC.
- **Coalesced UI streaming & CSS bucket safety:** Coalesce high-frequency stream deltas per animation frame, preserve DOM identity across session switches (avoid `key={sessionId}` remounts), and keep CSS rules compliant with `verify-css-selectors` (never place `:has()` outside the rightmost subject or leave `:has()`/`:not()`/`:empty` unkeyed).
- **Revision-keyed singleflight:** Deduplicate concurrent cold loads with explicit generation invalidation (`onPathsMutated`), bounded LRU eviction, and independent waiter cancellation.

## 3. Require a Negative Control

- Run the benchmark before coding, apply one causal change at a time, and prove a **negative control**: the tightened threshold or assertion must fail on the unoptimized implementation without breaking `desktop-continuous` / `web-remote-replayable` behavioral parity.
