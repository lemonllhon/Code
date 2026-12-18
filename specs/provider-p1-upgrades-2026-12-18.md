# Provider & Plugin Worker P1 Upgrades (2026-12-18, R08–R10)

## Scope & Source Pins

This specification covers Batch R-2 (`R08–R10`) from [specs/upstream-absorption-2026-12-18-candidates.md](upstream-absorption-2026-12-18-candidates.md), adapting Magpie (`2cf5f35ef0`) and `magpie-community/plugins` (`020ecc61a5`) improvements to LCode's Worker isolation, single-attempt routing, and vendor-pin architecture.

### Hard Boundaries & Redlines

1. **Zero anti-detection / client-spoofing absorption**:
   - `qoder` stays pinned at `0.2.71` (`89df5a62c5`), explicitly excluding `0.2.72..0.2.81` fingerprint spoofing.
   - `trae` stays pinned at `0.2.66` (`ca8c41bda5`), explicitly excluding `8a6241b7` IDE 3.4.x client spoofing and `ff2bff3a`/`66c1aee28` hidden POST retry loops.
   - `agy-cli` stays pinned at `0.1.95` (`c18d87f743`), retaining LCode's Host-owned installation and process lifecycle.
2. **Vendor version upgrades**:
   - `minimax`: `0.2.20` → `0.2.23` (`020ecc61a5`)
   - `kiro`: `0.1.55` → `0.1.57` (`020ecc61a5`)
   - `grok`: `0.2.16` → `0.2.17` (`020ecc61a5`)
3. **Zero credential or host-path leakage**:
   - Worker crash isolation and unexpected-exit stderr diagnostics MUST redact Bearer/JWT/API tokens, cookies, query secrets, and user filesystem paths before surfacing messages.

---

## R08: Plugin Worker Common Robustness

### State Owners & Boundaries

- **Worker Thread (`packages/provider-node/src/provider-auth/plugins/worker.mjs`)**:
  - Registers `process.on("unhandledRejection")` and `process.on("uncaughtException")` handlers during worker lifecycle.
  - Tags async failures with `workerData.channel` and active `scopes.getStore()?.operation` via `AsyncLocalStorage`, logging a single redacted diagnostic line to `stderr` instead of crashing sibling operations on an unawaited plugin rejection.
  - Guards non-object return values from plugin factory initialization (`hooksPromise`).
- **Host Worker Transport (`packages/provider-node/src/provider-auth/plugins/connection.ts` + `worker-stderr-tail.ts`)**:
  - `WorkerStderrTail` retains a bounded redacted tail (up to 8 lines / 1024 chars) from `worker.stderr`.
  - When a worker exits unexpectedly (`code !== 0`), the fail-all / cleanup error includes the redacted stderr tail without ever exposing raw tokens, cookies, or local home paths.
- **Single-Attempt Routing Guard (`packages/provider-node/src/provider-auth/plugins/single-attempt.ts`)**:
  - Under `!this.violated`, preserves MiniMax model-scoped 403 (`x-lcode-minimax-model-refusal: true`, stripped before returning) and Qoder enterprise `101400/insufficient_quota` 429 (`x-lcode-qoder-allowance: exhausted`, stripped before returning) instead of overwriting semantic status back to the raw upstream status.
- **Model Catalog Metadata (`model-details.mjs` + `catalog-operation.mjs`)**:
  - `modelDetails()` forwards `model.maxContextWindow ?? model.maxContext` as `maxContextWindow` when it is a positive safe integer, leaving `limit.context` as the default `contextWindow`.
  - `discoverCatalog()` passes `{ refresh: true }` on `modelCatalog` refresh operations.

---

## R09: Qoder Behavioral Adaptation (`0.2.71` Pin)

Implemented via `vendor-qoder-p1-1218-patch.mjs` (applied in the build-time vendor patch pipeline without changing `0.2.71` SHA-256 pin):

1. **Single-buffer `segmentEncode`** (upstream `edf4c0f2a`):
   - Preallocates one `Buffer.alloc(4 * Math.ceil(bytes.length / 3))`, writes alphabet char codes directly, fills trailing `$` (`36`), and converts with `.toString("ascii")`. Wire bytes are 100% identical while cutting peak memory on 20 MiB payloads from ~2.45 GiB to ~340 MiB.
2. **`qoder.com` Enterprise Models (`byok_enterprise`) & Org-Scoped Catalog** (upstream `909c2c643`):
   - Enables `enterpriseModels: true` on `SITES.qoder` only.
   - Appends `listing.byok_enterprise` entries with `source === "organization"` (deduplicated by `key`) after `sceneModels(listing)`.
   - Organization models set `free: false` (never exempted by `spareFree`) and preserve `enterprise_model_id` in `modelConfig()`.
   - Scopes `listingKey(cred)` with `machineId` and `orgId || orgName` on `enterpriseModels` sites so org changes invalidate stale catalogs.
3. **Enterprise `101400` + `insufficient_quota` → 429** (upstream `909c2c643`):
   - Maps `code === "101400"` with `upstream_code === "insufficient_quota"` to HTTP 429 (`usage limit reached: ...`) with `allowance: true` (header `x-lcode-qoder-allowance: exhausted`, stripped by `PluginSingleAttempt`).
4. **Windows `.cmd`/`.bat` Runtime Override** (upstream `dd02c520c`):
   - Escapes `.cmd`/`.bat` runtime-info paths and arguments via `cmd.exe /d /s /c` with `windowsVerbatimArguments: true`, rejecting NUL/CR/LF injection.

---

## R10: MiniMax / Kiro / Grok Vendor Upgrades & Trae / Agy-CLI P1 Adaptations

### Vendor Pin Upgrades

1. **MiniMax `0.2.20 → 0.2.23`**:
   - Synced at `020ecc61a5e47439c06957cbaba7ebad77ab86c6`.
   - Adapts `vendor-minimax-checkin-patch.mjs` for `answer(site, res, renewed, model)` and sets internal header `x-lcode-minimax-model-refusal: true` on `1008` model-scoped 403 responses.
   - Brings free-account check-in `ineligible` handling, `1008` → model-scoped 403 isolation, and `maxContext` advertisement (e.g. DeepSeek-Flash 400K default / 1M max).
2. **Kiro `0.1.55 → 0.1.57`**:
   - Synced at `020ecc61a5e47439c06957cbaba7ebad77ab86c6`.
   - Catches synchronous `execFile` throws during CLI refresh before falling back to refresh-token exchange; verified clean esbuild CJS bundling of runtime `node:sqlite` import.
3. **Grok `0.2.16 → 0.2.17`**:
   - Synced at `020ecc61a5e47439c06957cbaba7ebad77ab86c6`.
   - Catches synchronous `spawn` startup errors, reports clear failure message, cleans up newly created sign-in home directory, and clears the `LINK_WAIT` timer.

### Trae `0.2.66` Behavioral Adaptation (`vendor-trae-p1-1218-patch.mjs`)

1. **No-retry stream head/idle timeout** (from `ff2bff3a`, strictly omitting `askTrae` POST retry loops):
   - Bounds `sse(stream)` reads via `readWithin(reader, started ? idle : head, phase)` (defaults 300s head / 120s idle; overridable via `LCODE_TRAE_STREAM_HEAD_MS` / `LCODE_TRAE_STREAM_IDLE_MS` or `MAGPIE_TRAE_STREAM_*`, `0` disables).
   - Terminates stalled streams with `Quiet` error without re-sending POST requests; retries remain owned exclusively by LCode's Runner.
2. **3s commercial billing settlement, cache clamp, and SSE keepalive** (from `268f9fc3` + `8ced61bd`):
   - Waits up to 3000ms (`BILLING_WAIT`) for `cacheRead` or `credits` to move past baseline (`settled(record)`), preventing half-written input-only rows from freezing `cached_tokens = 0`.
   - Clamps reported `cacheRead` to `usage.prompt_tokens`.
   - Keeps SSE stream alive with `: keepalive` comments while billing settles (`Math.max(10, Math.floor(tune.keepEvery / 4))`).
3. **Trae CN `4011` sustained-refusal classification** (from `08eb6426`):
   - Includes `(code 4011)` on Trae CN 4011 refusals.
   - Tracks consecutive unanswered 4011 streaks per account in memory; when a streak spans ≥ 30 minutes (or hits on the first request after ≥ 30 minutes idle), returns HTTP 429 with `Retry-After: 1800` and non-quota wording so LCode rests the account cleanly; clears streak on any answered turn.

### Agy-CLI `0.1.95` P1 Adaptation (`vendor-agy-p1-1218-patch.mjs` + `agy-cli-install.mjs`)

1. **Gemini 4 Neon 512K context window** (from `f5bf1a17`):
   - `modelLimits()` maps `gemini-4-neon` (and effort suffixes) to `{ context: 524288, output: 65536 }`.
2. **Degraded empty-catalog session → retryable 502** (from `a7bd0e03`):
   - Tracks `offeredHere` and `catalogDegraded` on `Proc` (cleared on `config_option_update` with models).
   - When `#setModel` fails with `Unknown model ID` on a degraded session (and `refusalNow` finds no Google account refusal), throws retryable HTTP 502 (`code: "degraded_session"`) instead of HTTP 400.
3. **Collapse-loop / overfull client-fold guard** (from `c0add3ff` + `8794d5ce`):
   - Tracks `toldWindow`, `turnSeq`, and `foldReusedAtTurn` on `Proc`.
   - Refuses message-reducing mid-tool-turn session reuse when `toldWindow > Math.floor((context - output) / 2)` (`foldOverfull()`) or on back-to-back turns after a previous fold reuse (`foldLooping()`), while keeping in-place tool-result clearing allowed.
4. **Windows transient rename retry & backup rollback** (`agy-cli-install.mjs`, from `b9482de1`):
   - Retries `EBUSY`/`EPERM`/`EACCES` on `rename` with bounded backoff during `publish()`.
   - Rolls back `.old-<tag>.exe` if publishing `staged -> bin` fails, and leaves the backup intact on disk if rollback itself fails while `bin` is absent.

---

## Acceptance Scenarios

1. **R08**: Unhandled rejection in a worker does not crash sibling calls; unexpected worker exit surfaces redacted stderr tail with Bearer/JWT/home paths masked; `PluginSingleAttempt.preserve()` preserves MiniMax model-scoped 403 and Qoder enterprise 429 while stripping internal headers; `modelDetails()` forwards `maxContext` as `maxContextWindow`.
2. **R09**: Single-buffer `segmentEncode` matches reference output across edge lengths & UTF-8/CJK payloads; `qoder.com` Enterprise `byok_enterprise` organization models appear with `free: false` and `enterprise_model_id`; `101400` + `insufficient_quota` maps to 429; Windows `.cmd` runtime override builds safe `cmd.exe` spawn spec and rejects CR/LF/NUL.
3. **R10**: MiniMax `0.2.23`, Kiro `0.1.57`, Grok `0.2.17` pass vendor SHA-256 verification and esbuild worker bundling; MiniMax `1008` returns model-scoped 403 and `maxContext` flows to catalog; Trae quiet stream terminates without hidden POST retries, billing waits for settled cache/credits and clamps `cached_tokens`, and CN 4011 ≥ 30min returns `Retry-After: 1800`; Agy-CLI reports Neon 512K, returns 502 on empty-catalog `Unknown model ID`, blocks overfull/looping folds, and retries Windows transient `EBUSY` renames with rollback safety.
