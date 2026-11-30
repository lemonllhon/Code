# Runtime Error Log Noise Reduction & Windows OS Shutdown Handling

## Background

Production log inspection (`~/.lcode/v2/logs/2026-11-30.log`) identified two classes of false-positive `[error]` entries and crash telemetry:

1. **Client-initiated cancellation in `ProviderAccountTransport`**:
   - When the user clicks Stop (`phase: "execute"`) or interrupts a streaming turn (`phase: "response"`, `responseStatus: 200`), or when the transport is disposed during shutdown, the local HTTP client closes its socket before `res.writableFinished`.
   - `ProviderAccountTransport` previously treated these client-disconnect / dispose aborts identically to upstream transport failures, logging `[error] OAuth model transport failed`.
2. **Windows OS logoff / shutdown agent exits and reconnect storm**:
   - During Windows session shutdown/logoff, the OS terminates running agent child processes with `0x40010004` (`DBG_TERMINATE_PROCESS`). Because stdio EOF fires before `child.once("exit")`, `firstCleanupReason` is recorded as `"protocol-close"` while `terminationIntent` is unset.
   - Before Main exits, Renderer reconnects and Host spawns new agent processes, which fail DLL initialization with `0xC000026B` (`STATUS_DLL_INIT_FAILED_LOGOFF`).
   - `LCodeAgentProcessManager` previously classified both exit codes as `terminationKind: "unexpected"`, emitting `[error] LCode agent process exited unexpectedly`, triggering false `perf_agent_crash` telemetry, and allowing repeated doomed respawns.

## Ownership & State Boundaries

### 1. `ProviderAccountTransport` (`packages/services/src/model-provider/providerAccountTransport.ts`)

- **Single owner**: `ProviderAccountTransport` owns local HTTP connection cancellation state per request (`clientDisconnected`, `upstreamStreamErrored`) and transport lifecycle (`#disposing`).
- **Event order**:

```text
Case A: Client stop / turn interrupt / transport dispose
  client closes socket (or dispose()) -> !res.writableFinished && !upstreamStreamErrored
    -> clientDisconnected = true -> controller.abort()
    -> execute() throws AbortError OR pipeline() throws ERR_STREAM_PREMATURE_CLOSE
    -> catch: cancelledByClientOrDispose === true
    -> logger.debug (no logger.error), res.destroy() if still open

Case B: Upstream failure (execute error or mid-stream ReadableStream error)
  execute() throws OR source.once("error") sets upstreamStreamErrored = true
    -> pipeline() destroys res (res.on("close") sees upstreamStreamErrored === true)
    -> catch: cancelledByClientOrDispose === false
    -> reportTransportFailure() -> logger.error + 502 JSON (if !headersSent) or res.destroy()
```

- **Invariants**:
  - Upstream `execute()` errors (including upstream-originated `AbortError` when the client did not disconnect) and upstream `ReadableStream` mid-stream errors MUST continue to log via `logger.error` without exposing secrets.
  - Client-initiated disconnects and `dispose()` cancellations MUST NOT log `logger.error`.

### 2. Agent Process Exit & Windows Session Shutdown

- **Single owners**:
  - `packages/services/src/lcode-agent/windowsSessionShutdown.ts`: pure classification helper for Windows OS session shutdown exit codes (`0x40010004`, `0xC000026B`).
  - `LCodeAgentProcessManager` (`packages/services/src/lcode-agent/lcodeAgentProcessManager.ts`): owns agent process lifecycle classification and spawn admission (`this.disposed`).
  - Desktop Main (`packages/desktop/src/main/index.ts`): owns application quit barrier (`prepareAppQuit`) and subscribes to Windows `BrowserWindow` `session-end`.
- **Event order**:

```text
Windows OS shutdown / logoff
  ├─► BrowserWindow "session-end" -> forceQuitRef = true -> prepareAppQuit("win32-session-end") -> Host dispose
  └─► Child exit(0x40010004 or 0xC000026B) on win32 without explicit terminationIntent
        -> resolveAgentExitTermination() -> { terminationKind: "expected", terminationReason: "os-session-shutdown" }
        -> info log only (no errorLog, no perf_agent_crash)
        -> if code === 0xC000026B: latch manager.disposed = true & abortAllPendingStarts() to stop respawn storm
```

- **Invariants**:
  - Explicit `terminationIntent` (e.g. `idle-timeout`, `manager-dispose`, `request-timeout`) always takes precedence.
  - Non-`win32` platforms never treat `0x40010004` or `0xC000026B` as OS shutdown codes.
  - Real unexpected exits (e.g., exit code `1`, `SIGSEGV`, or `protocol-close` with non-shutdown exit codes) continue to classify as `terminationKind: "unexpected"` and report `perf_agent_crash`.

## Acceptance Scenarios

1. **Client aborts during `execute` phase**: `ProviderAccountTransport` does not call `console.error`.
2. **Client aborts during `response` phase (after HTTP 200 SSE headers & chunk)**: `ProviderAccountTransport` does not call `console.error`.
3. **Transport `dispose()` during active request**: `ProviderAccountTransport` does not call `console.error`.
4. **Upstream stream error after HTTP 200 SSE headers**: `ProviderAccountTransport` still calls `console.error` with safe `phase: "response"` diagnostic and no secret leakage.
5. **Upstream `AbortError` while client stays connected**: `ProviderAccountTransport` still returns `502` and calls `console.error`.
6. **Windows `0x40010004` exit after `protocol-close`**: classified as `terminationKind: "expected"`, `terminationReason: "os-session-shutdown"`, no `error` log, no `perf_agent_crash`.
7. **Windows `0xC000026B` exit**: classified as `terminationKind: "expected"`, `terminationReason: "os-session-shutdown"`, manager latches `disposed` and rejects subsequent `getClient()` calls immediately without respawning.
8. **Non-`win32` or regular non-zero exit (e.g. code `1`)**: remains `terminationKind: "unexpected"` and preserves `firstCleanupReason`.
