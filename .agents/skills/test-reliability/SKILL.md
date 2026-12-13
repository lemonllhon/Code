---
name: test-reliability
description: Design, review, and diagnose LCode tests and fixtures that risk nondeterminism under CI concurrency, multi-process Electron/Host/CLI/execd lifecycles, shared ports/files, Windows file locks, clocks, or asynchronous teardown. Use when writing or fixing tests involving subprocesses, sockets, SQLite, timers, or cross-platform filesystem behavior.
---

# Reliable LCode Tests

Build tests that remain deterministic across Windows, macOS, and Linux under parallel execution—never only when run alone on an idle machine.

## 1. Model Overlapping Execution

Assume multiple `node --test` files, worker threads, `lcode-execd` daemons, or Desktop/Web E2E processes can run concurrently on the same host:

- Bind loopback servers with `listen(0)` and read the assigned port only after the `"listening"` event fires. Never scan for a free port and bind it later.
- Allocate isolated temporary directories via `mkdtemp(join(tmpdir(), "lcode-<topic>-"))`; never share predictable paths, SQLite databases, or named pipes/sockets across tests.
- When exercising Electron or the built-in browser, always launch an independent process with a temporary `userData` directory and clean up only resources created by the test.

## 2. Synchronize on Observable State (Never Sleep)

Per root `AGENTS.md`, **never use timeouts or fixed `sleep` delays to mask synchronization**:

- Await explicit readiness handshakes, state transitions, deferred barrier promises, or committed session events.
- Use barriers/latches to place concurrency races at exact overlap points; running a test 20 times in a loop does not prove race safety.
- Keep outer test timeouts substantially larger than internal product deadlines under test so load never turns an expected product timeout into a test runner timeout.

## 3. Contain Process-Global State

Treat `process.env`, `process.cwd()`, fake timers, `TZ`/locale, and global `fetch` hooks as exclusive mutable state:

- Capture whether an env key was **absent (`undefined`) or present**, and restore that exact state (`delete process.env[k]` when originally absent) inside `try/finally` or `t.after(...)`.
- Remember Windows matches `process.env` keys **case-insensitively** (`HTTP_PROXY` and `http_proxy` share one slot on Win32).

## 4. Respect OS & Calendar Truths

- **Windows handles & junctions:** File handles close asynchronously after child termination; await full process-tree settlement (`Job Object` / `close` event) before `rm(..., { recursive: true, force: true })`. Unlink directory junctions/symlinks (`lstat().isSymbolicLink()`) before recursive traversal when writing custom cleanup.
- **Filesystem timestamps:** NTFS rounds `mtime` to 100ns ticks while POSIX filesystems vary; re-read actual disk `stat.mtimeMs` rather than assuming lossless round-trip of synthetic fractional timestamps.
- **Run-date independence:** Never combine hardcoded fixture timestamps with the real wall clock (`Date.now()`); inject `now` or derive fixture timestamps from the same clock so tests never break on month/year/DST rollovers.

## 5. Dispose to Quiescence & Prove Red-to-Green

- Calling `abort()`, `kill()`, or `close()` without awaiting child exit, socket close, or worker termination is incomplete teardown and leaks locks into subsequent tests.
- Always observe the test **fail on the broken behavior (Red)** before applying the fix, and assert concrete external facts (file write count, actual HTTP POST count, `desktop-continuous` vs `web-remote-replayable` snapshot parity) rather than self-reported flags.
