# On-Demand Full-Stack Process Memory Breakdown & Soft Memory Ceiling Spec (`U07`)

> Source pin: Magpie `63364af65` (`internal/ramuse`), `7a8f4118e` (`internal/proc/memlimit.go`).
> Target: `zcode-full` Resource Manager (`packages/shared`, `packages/ui`).

## 1. Goals & Ownership

1. **Zero-Polling Click-Triggered Full-Stack Memory Breakdown**:
   - Extends `ResourceManagerApp` with a dedicated `breakdown` tab (`内存拆解 / Breakdown`) that runs **zero background timers**.
   - Captures a single `ResourceUsageSnapshot` only when the user switches to `breakdown` or explicitly clicks **Capture snapshot**.
   - Classifies processes deterministically into 7 architectural stacks:
     - `electron` (Main / Renderer / GPU / Utility)
     - `host` (Local Host / Scheduler)
     - `agent` (LCode Agent CLI workers)
     - `execd` (`lcode-execd` Rust native execution daemon)
     - `lsp` (Per-language LSP breakdown: TypeScript, Python, Rust, Go, C/C++, Java, C#, Other LSP)
     - `mcp` (MCP servers & plugin subprocesses)
     - `other` (Other child processes)
2. **Soft Low-Memory Ceiling (`resolveSoftMemoryCeiling`)**:
   - In `@lcode/shared/node` (`runtimeMemoryBudget.ts`), reuses `readRuntimeMemorySnapshot` (Linux cgroup v2 `memory.max`/`memory.high`, v1 `memory.limit_in_bytes`, macOS/Windows `os.totalmem()`).
   - Computes `max(Math.floor(usableBytes / 4), 256 MiB)` as a non-fatal advisory soft ceiling while preserving explicit user `NODE_OPTIONS` (`--max-old-space-size`).
   - Surfaced in the breakdown panel so users can immediately see whether total LCode RSS exceeds the soft ceiling.
3. **Actionable Diagnostics**:
   - One-click **Export sanitized diagnostics JSON** (`buildSanitizedMemoryBreakdownExport`) strips PIDs, usernames, home paths, and command lines — exporting only stack roles, per-language LSP aggregates, RSS bytes/MiB, percentage shares, soft ceiling comparison, and ISO timestamp.
   - Optional one-click **Restart idle LSP** callback (`onRestartIdleLsp`) when LSP servers are consuming memory.

## 2. Acceptance Scenarios

1. `classifyFullStackMemoryBreakdown` accurately attributes Electron, Host, Agent, `lcode-execd`, per-language LSP (`typescript-language-server`, `rust-analyzer`, `pyright`, `gopls`), and MCP processes and sums RSS without double-counting.
2. `buildSanitizedMemoryBreakdownExport` emits strictly sanitized JSON containing zero absolute paths, zero usernames, and zero raw PIDs.
3. `resolveSoftMemoryCeiling` returns `max(usable/4, 256 MiB)` (e.g., 2 GiB cgroup -> 512 MiB; 512 MiB container -> 256 MiB floor) and honors user `--max-old-space-size` when set.
4. `ResourceManagerApp` on `initialTab="breakdown"` renders the breakdown panel with zero background polling and exposes export + refresh triggers.
