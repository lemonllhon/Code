# Cross-Platform Reliability Hardening & CI Zero-Race Infrastructure (2026-12-18, R11–R12)

## Scope & Source Pins

This specification covers Batch R-3 (`R11–R12`) from [specs/upstream-absorption-2026-12-18-candidates.md](upstream-absorption-2026-12-18-candidates.md), adapting cross-platform reliability fixes from Magpie (`62fc295cd`, `915d9e34e`, `aee33d4ea`, `2643e3e5a`, `0f39b02bc`) and zero-race test infrastructure + engineering guardrails from `magpie-community/plugins` (`a994412ab`, `6d8310524`) and Magpie `LESSONS.md`.

---

## R11: Cross-Platform Reliability Hardening

### 1. Skill & Extension OS Metadata Filtering (`desktop.ini`, `Thumbs.db`, `.DS_Store`)

- **Single Source of Truth (`packages/shared/src/domains/extensions/skill-scan-policy.ts`)**:
  - Exports `SKILL_IGNORED_OS_METADATA_FILES` (`".ds_store"`, `"desktop.ini"`, `"thumbs.db"`) and `isIgnoredOsMetadataEntry(entryName: string): boolean` (case-insensitive).
  - `shouldWalkSkillDirectoryEntry(entryName)` returns `false` for ignored OS metadata entries.
- **Sibling Callers**:
  - `packages/services/src/domains/extensions/skills/skillDiscoveryWalk.ts`: re-exports `isIgnoredOsMetadataEntry`.
  - `packages/services/src/domains/extensions/skill-sync/skillSyncArchive.ts`: `appendTarEntry()` skips ignored OS metadata files so Explorer/Finder metadata never leaks into synced bundles.
  - `packages/services/src/domains/extensions/skill-sync/skillSyncService.ts`: `computeDirectorySize()` skips ignored OS metadata entries.
  - `packages/services/src/domains/extensions/security/extensionSecurityScanner.ts`: `collectFiles()` skips ignored OS metadata files.
  - `apps/lcode-cli/packages/bootstrap/src/app/bundled-plugin-source.ts`: skips `desktop.ini` and `Thumbs.db` case-insensitively alongside `.DS_Store`.

### 2. Large Git Repository Partial-Clone & Sparse Checkout Fallback

- **Owner (`apps/lcode-cli/packages/adapters/src/plugins/marketplace-git-source.ts`)**:
  - Exports `isPartialCloneUnsupportedError(error: unknown): boolean` detecting private/older Git remotes that reject `--filter=blob:none` (e.g., `filtering not recognized`, `does not support --filter`, `uploadpack.allowfilter`, protocol v0).
  - Exports `normalizeGitSparsePath(rawPath: string): string` cleaning leading/trailing slashes and rejecting `..` traversal.
  - `resolveGitPluginSource(input)`: when `input.path` is non-empty and `input.sha` is unset, attempts `--depth 1 --filter=blob:none --sparse` followed by `sparse-checkout set <subpath>` so >200 MiB monorepos only download blobs inside the requested skill/plugin directory. If the host rejects partial clone (`isPartialCloneUnsupportedError`), automatically falls back to standard shallow clone (`--depth 1`) while still scoping resolution strictly within `input.path`.
  - `cloneMarketplaceSource(...)`: likewise falls back from `--filter=blob:none --sparse` to shallow clone + `sparse-checkout set` when a remote rejects partial clone filters.

### 3. Windows `.cmd`/`.bat` GUI-Executable Probe Guard

- **Owner (`packages/services/src/foundation/system/windowsGuiExecutableGuard.ts`)**:
  - `isWindowsGuiPeHeader(bytes: Uint8Array): boolean`: parses PE (`MZ` → `e_lfanew` → `PE\0\0` → PE32 `0x10b` / PE32+ `0x20b` → Subsystem == `2` `IMAGE_SUBSYSTEM_WINDOWS_GUI`).
  - `isWindowsGuiExecutable(filePath: string): Promise<boolean>`: inspects `.exe` PE headers directly and inspects `.cmd`/`.bat` wrappers (up to 16 KiB), skipping `REM`/`::` comments, allowing wrappers that set `ELECTRON_RUN_AS_NODE=1` (VS Code / Cursor / Antigravity CLI shims) or console targets (`node.exe`), expanding `%~dp0` and `set VAR=VAL`, and returning `true` if a launched `.exe` target is a Windows GUI-subsystem PE executable.

### 4. Atomic Write Failure & No-Op Notification Suppression

- **Owner (`packages/services/src/foundation/fs/atomicFileUtils.ts`)**:
  - Extends `AtomicWriteTextOptions` with:
    - `skipIfUnchanged?: boolean`: reads existing UTF-8 target content under the file lock; if byte-identical, skips temp-file write and rename.
    - `onCommitted?: () => void | Promise<void>`: invoked **only after** `rename` or `link` actually commits a write; NEVER invoked when `writeFile`/`rename`/`link` throws or when `skipIfUnchanged` short-circuits a no-op write.
  - Exports `atomicWriteTextIfChanged(filePath, content, options): Promise<boolean>` returning `true` if committed and `false` if skipped as byte-identical.

### 5. Markdown Fence-Aware HTML Sanitizer

- **Owner (`packages/ui/src/features/conversation/model/markdownFenceScanner.ts`)**:
  - Exports `stripHtmlOutsideMarkdownFences(markdown: string): string`: single-pass O(n) line/character scanner honoring length-matched CommonMark 3+ backtick (` ``` `) and tilde (`~~~`) code fences (0–3 leading spaces).
  - Strips raw `<script>...</script>`, `<style>...</style>`, and HTML comments `<!-- ... -->` **only outside** fenced code blocks, preserving code examples verbatim in bounded linear time.

### 6. `crates/lcode-execd` VFS Cache Key Audit (Windows NTFS Append Mtime Freeze)

- Audited `crates/lcode-execd/crates/execd-vfs/src/lib.rs` (`read_file_bytes_io` and `get_outline`): both file and outline caches validate **`entry.size == size && entry.mtime_ns == mtime_ns`**.
- Adds explicit unit regression test `same_mtime_size_growth_invalidates_file_and_outline_cache` in `crates/lcode-execd/crates/execd-vfs/src/lib.rs` verifying that appending bytes while preserving identical `mtime` invalidates both cached file bytes and cached outline snapshots.

---

## R12: CI Test Zero-Race Infrastructure & Engineering Guardrails

### 1. Reusable Zero-Race Loopback Port Helper (`scripts/test-support/free-port.mjs` + `.d.mts`)

- `listenFree(server, host = "127.0.0.1")`: binds an existing server directly on `127.0.0.1:0` so the kernel assigns the port directly to the owning socket (eliminates bind-close-rebind TOCTOU).
- `startOnFreePort(start, opts)`: retries `EADDRINUSE` across fresh loopback ports when an external child process binds the port itself.
- `startOnPort(port, start, opts)`: retries transient `EADDRINUSE` when re-binding a specific recently released port.

### 2. Loopback Wildcard Listener Static Guard (`scripts/test-support/loopback-bind-guard.mjs`)

- Scans test files for wildcard `.listen(0)` / `Bun.serve({ port: 0 })` calls omitting an explicit loopback host (`127.0.0.1`, `::1`, `localhost`, or `unix`), paired with a live socket test proving a neighbour bind on `127.0.0.1` throws `EADDRINUSE` while the `listenFree` server keeps serving cleanly.

### 3. Magpie `LESSONS.md` 9 Engineering Guardrails Encoded in Skills

- Updates `.agents/skills/test-reliability/SKILL.md` and `.agents/skills/code-review/SKILL.md` with the 9 proven guardrails:
  1. Remote fetch strips host credentials (cookies, auth, proxy headers never cross origin boundaries).
  2. Subprocess exit waits for stream flush and process-tree settlement.
  3. Test waits bind to generation numbers or observable events, never fixed sleeps.
  4. Resource cleanup executes in LIFO order and is idempotent under partial-init failure.
  5. Test loopback servers bind explicit `127.0.0.1:0` (`listenFree` / `startOnFreePort`), never wildcard `:0` or scan-then-rebind.
  6. Fixes reach every sibling (OS, delivery channel, stream/non-stream, sync/async).
  7. Failed read / unknown error means `unknown`, never collapsed to `missing` or `expired`.
  8. Nothing blocks on network/IPC while holding a lock needed by readers.
  9. Every guarantee test demonstrably fails without the fix (Red-to-Green), and third-party fixtures carry upstream LICENSE/NOTICE.

---

## Acceptance Scenarios

1. **R11**: `desktop.ini`/`Thumbs.db`/`.DS_Store` excluded by `isIgnoredOsMetadataEntry`, skill archive export, directory size, and security scan; Git monorepo plugin source uses `--filter=blob:none --sparse` and falls back cleanly on hosts rejecting partial clone; Windows GUI PE / `.cmd` guard blocks GUI wrappers while allowing `ELECTRON_RUN_AS_NODE=1` and console targets; `atomicWriteTextIfChanged` skips identical writes and suppresses `onCommitted` on write/rename failures; `stripHtmlOutsideMarkdownFences` strips prose `<script>`/`<style>`/`<!-- -->` while preserving fenced code blocks verbatim; `execd-vfs` test confirms size-change invalidation with frozen `mtime`.
2. **R12**: `free-port.test.mjs` and `loopback-bind-guard.test.mjs` pass cleanly, proving zero-race loopback binding and `EADDRINUSE` neighbour rejection; `.agents/skills/test-reliability/SKILL.md` and `.agents/skills/code-review/SKILL.md` contain all 9 guardrails.
