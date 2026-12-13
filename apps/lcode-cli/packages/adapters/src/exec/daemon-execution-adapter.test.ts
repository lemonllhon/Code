import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  ProjectMemoryReviewItemSchema,
  type ExecutionPort,
  type ExecutionRequest,
  type ExecutionResult,
} from "@lcode/contracts";
import { createNodeFileSystemAdapter } from "../fs/index.js";
import { ExecdClient } from "./execd-client.js";
import { createDaemonExecutionAdapter, resolveExecdBinaryPath } from "./index.js";

function createCountingFallbackPort(inner?: ExecutionPort): {
  port: ExecutionPort;
  getRunCalls: () => number;
  getLifecycleCalls: () => number;
} {
  let runCalls = 0;
  let lifecycleCalls = 0;
  const dummyResult = (text: string): ExecutionResult => {
    const now = new Date();
    return {
      status: "completed",
      exitCode: 0,
      stdout: { text, bytes: Buffer.byteLength(text), truncated: false },
      stderr: { text: "", bytes: 0, truncated: false },
      durationMs: 1,
      timedOut: false,
      cancelled: false,
      startedAt: now,
      completedAt: now,
    };
  };
  return {
    getRunCalls: () => runCalls,
    getLifecycleCalls: () => lifecycleCalls,
    port: {
      async run(request, options) {
        runCalls += 1;
        if (inner) return await inner.run(request, options);
        return dummyResult("from-fallback-run");
      },
      async runBashWithBackgroundLifecycle(request, lifecycle, options) {
        lifecycleCalls += 1;
        if (inner?.runBashWithBackgroundLifecycle) {
          return await inner.runBashWithBackgroundLifecycle(request, lifecycle, options);
        }
        return { kind: "foreground", result: dummyResult("from-fallback-lifecycle") };
      },
      async close() {
        await inner?.close?.();
      },
    },
  };
}

test("resolveExecdBinaryPath enforces absolute path security and respects disable flags", () => {
  const realBinary = resolveExecdBinaryPath({ processEnv: {} });
  assert.ok(realBinary, "expected compiled release lcode-execd binary in repo");

  assert.equal(
    resolveExecdBinaryPath({
      processEnv: { LCODE_EXECD_BINARY: "lcode-execd.exe" },
      allowDevRepoFallback: true,
    }),
    undefined,
    "relative LCODE_EXECD_BINARY must be rejected without falling back to PATH",
  );
  assert.equal(
    resolveExecdBinaryPath({
      processEnv: { LCODE_EXECD_DISABLED: "1", LCODE_EXECD_BINARY: realBinary },
    }),
    undefined,
  );
});

test("DaemonExecutionAdapter runs Tier-0 pipelines, write-through VFS invalidation, outline, and CompatibilityGate fallback", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "lcode-daemon-adapter-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));

  const targetTs = join(workspace, "service.ts");
  await writeFile(
    targetTs,
    [
      "export interface Config {",
      "  token: string;",
      "}",
      "export class TokenService {",
      "  verify(): string {",
      '    return "v1_secret";',
      "  }",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  const fallback = createCountingFallbackPort();
  const adapter = createDaemonExecutionAdapter({
    fallbackPort: fallback.port,
    workspaceRoot: workspace,
    processEnv: {},
  });
  t.after(() => adapter.close?.());

  const fsAdapter = createNodeFileSystemAdapter({
    onPathsMutated: (paths) => adapter.invalidatePaths?.(paths),
  });

  // 1. Foreground auto_on_timeout Bash pipeline hits lcode-execd Tier-0 builtin (0 fallback calls)
  const bashReq: ExecutionRequest = {
    command: {
      mode: "shell",
      command: "rg -o v1_secret service.ts | wc -l",
      shellProfile: "posix-bash",
    },
    cwd: workspace,
    captureCwdAfterSuccess: true,
  };
  const lifecycleRes = await adapter.runBashWithBackgroundLifecycle!(bashReq, {
    mode: "auto_on_timeout",
  });
  assert.equal(lifecycleRes.kind, "foreground");
  assert.equal(lifecycleRes.result.stdout.text.trim(), "1");
  assert.equal(fallback.getLifecycleCalls(), 0);

  // 2. Write-through VFS invalidation: mutate via NodeFileSystemAdapter and read immediately (0ms stale window)
  await fsAdapter.writeTextFile({
    path: targetTs,
    content: [
      "export class TokenService {",
      "  verify(): string {",
      '    return "v2_updated";',
      "  }",
      "}",
      "",
    ].join("\n"),
  });

  const afterWrite = await adapter.run({
    command: {
      mode: "shell",
      command: "cat service.ts | rg v2_updated",
      shellProfile: "posix-bash",
    },
    cwd: workspace,
  });
  assert.equal(afterWrite.exitCode, 0);
  assert.match(afterWrite.stdout.text, /v2_updated/u);
  assert.equal(fallback.getRunCalls(), 0);

  // 3. Native zero-spawn Outline extraction
  const outline = await adapter.extractOutline!({
    path: targetTs,
    workspaceRoot: workspace,
  });
  assert.ok(outline);
  assert.equal(outline.language, "typescript");
  assert.ok(outline.symbols.some((s) => s.name === "TokenService"));

  // 4. CompatibilityGate fallback on unsupported PCRE2 flag (`rg -P`) in auto_on_timeout mode
  const fallbackLifecycle = await adapter.runBashWithBackgroundLifecycle!(
    {
      command: {
        mode: "shell",
        command: "rg -P '(?<=return )\"v2\"' service.ts",
        shellProfile: "posix-bash",
      },
      cwd: workspace,
    },
    { mode: "auto_on_timeout" },
  );
  assert.equal(fallbackLifecycle.kind, "foreground");
  assert.equal(fallback.getLifecycleCalls(), 1);
  assert.equal(fallbackLifecycle.result.stdout.text, "from-fallback-lifecycle");

  // 5. Explicit background lifecycle delegates directly to fallback port
  await adapter.runBashWithBackgroundLifecycle!(bashReq, { mode: "explicit" });
  assert.equal(fallback.getLifecycleCalls(), 2);

  // 6. Single-frame native runBatch DAG over lcode-execd (with dynamic $VAR, $?, and $OUT_<id>)
  const batchOut = await adapter.runBatch!({
    cwd: workspace,
    workspaceRoot: workspace,
    jobs: [
      { id: "step_a", command: 'X=hello; echo "$X:$?"' },
      { id: "step_b", command: "rg -c TokenService service.ts" },
      {
        id: "join_ab",
        command: 'echo "a=$OUT_step_a|b=$OUT_step_b"',
        after: ["step_a", "step_b"],
      },
    ],
  });
  assert.ok(batchOut, "expected native batch response from lcode-execd");
  assert.equal(batchOut.results.length, 3);
  // 7. Single-command fastForegroundEligible read-only Bash runs directly via lcode-execd
  // without falling back to NodeExecutionAdapter's shell startup wrapper
  const fastForegroundOut = await adapter.runBashWithBackgroundLifecycle!(
    {
      command: {
        mode: "shell",
        command: `${JSON.stringify(process.execPath)} -e "process.stdout.write('direct-execd-readonly')"`,
        shellProfile: "posix-bash",
      },
      cwd: workspace,
      fastForegroundEligible: true,
    },
    { mode: "auto_on_timeout" },
  );
  assert.equal(fastForegroundOut.kind, "foreground");
  assert.equal(fastForegroundOut.result.stdout.text, "direct-execd-readonly");
  assert.equal(fallback.getLifecycleCalls(), 2, "fastForegroundEligible must not invoke fallback");
});

test("ExecdClient trips startup circuit breaker after 3 consecutive boot failures", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-execd-breaker-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const brokenBin = join(dir, process.platform === "win32" ? "broken.cmd" : "broken.sh");
  await writeFile(
    brokenBin,
    process.platform === "win32"
      ? "@echo invalid_frame\r\n@exit /b 1\r\n"
      : "#!/bin/sh\necho invalid\nexit 1\n",
    { mode: 0o755 },
  );

  // Point at a missing/non-executable file path after creating it so spawn/handshake fails immediately
  const missingBin = join(dir, "nonexistent-execd-binary");
  const client = new ExecdClient(missingBin, {});
  t.after(() => client.close());

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    assert.equal(client.isCircuitOpen(), false);
    const res = await client.outline({ path: brokenBin });
    assert.equal(res, undefined);
  }
  assert.equal(client.isCircuitOpen(), true, "circuit breaker must open after 3 failures");
  const t0 = performance.now();
  const shortCircuited = await client.outline({ path: brokenBin });
  assert.equal(shortCircuited, undefined);
  assert.ok(performance.now() - t0 < 20, "open breaker must short-circuit without spawning");
});

test("DaemonExecutionAdapter fails open cleanly when disabled", async () => {
  const fallback = createCountingFallbackPort();
  const adapter = createDaemonExecutionAdapter({
    fallbackPort: fallback.port,
    processEnv: { LCODE_EXECD_DISABLED: "1" },
  });
  const res = await adapter.run({
    command: { mode: "shell", command: "echo hi" },
  });
  assert.equal(res.stdout.text, "from-fallback-run");
  assert.equal(fallback.getRunCalls(), 1);
  assert.equal(await adapter.extractOutline!({ path: "/tmp/a.ts" }), undefined);
  await adapter.close?.();
});

test("DaemonExecutionAdapter falls back on out-of-workspace paths and syncs NodeProjectMemory applyReview/undoChange", async (t) => {
  const outer = await mkdtemp(join(tmpdir(), "lcode-daemon-mem-"));
  t.after(() => rm(outer, { recursive: true, force: true }));
  const workspace = join(outer, "repo");
  const profileMem = join(outer, "profile-memory");
  await mkdir(workspace, { recursive: true });
  await mkdir(profileMem, { recursive: true });
  await writeFile(join(profileMem, "MEMORY.md"), "- [Note](note.md)\n", "utf8");

  const fallback = createCountingFallbackPort();
  const adapter = createDaemonExecutionAdapter({
    fallbackPort: fallback.port,
    workspaceRoot: workspace,
    processEnv: {},
  });
  t.after(() => adapter.close?.());

  const fsAdapter = createNodeFileSystemAdapter({
    onPathsMutated: (paths) => adapter.invalidatePaths?.(paths),
  });

  // 1. Out-of-workspace profile memory path falls back cleanly instead of returning fake exitCode=1
  const outOfWorkspaceRead = await adapter.runBashWithBackgroundLifecycle!(
    {
      command: {
        mode: "shell",
        command: `cat "${profileMem.replaceAll("\\", "/")}/MEMORY.md"`,
        shellProfile: "posix-bash",
      },
      cwd: workspace,
    },
    { mode: "auto_on_timeout" },
  );
  assert.equal(outOfWorkspaceRead.kind, "foreground");
  assert.equal(outOfWorkspaceRead.result.exitCode, 0);
  assert.equal(outOfWorkspaceRead.result.stdout.text, "from-fallback-lifecycle");
  assert.equal(fallback.getLifecycleCalls(), 1);

  // 2. Workspace memory `.lcode/memory`: Tier-0 reads work, Tier-0 direct mutations fall back,
  // and background applyReview / undoChange invalidate lcode-execd VFS cache in 0ms.
  const wsMemoryRoot = join(workspace, ".lcode", "memory");
  await mkdir(wsMemoryRoot, { recursive: true });
  await fsAdapter.projectMemory.registerRoot(wsMemoryRoot);

  const sha = (s: string) => `sha256:${createHash("sha256").update(s).digest("hex")}`;
  const makeProposal = (content: string, expectedHash: string | null) => {
    const item = {
      id: "item-0001",
      fileName: "exec-env.md",
      content,
      reason: "Supported workspace fact",
      sourceIds: ["source-001"],
      expectedHash,
    };
    return {
      draft: {
        fingerprint: sha(`${content}:${expectedHash ?? "new"}`),
        sources: [
          {
            id: "source-001",
            kind: "session" as const,
            reference: "fixture-session",
            revision: "revision-1",
          },
        ],
        items: [item],
        partial: false,
        summary: "Memory update",
      },
      expectedItemHash: sha(JSON.stringify(ProjectMemoryReviewItemSchema.parse(item))),
    };
  };

  const p1 = makeProposal("version_one_fact\n", null);
  const saved1 = await fsAdapter.projectMemory.saveReview({
    rootDir: wsMemoryRoot,
    draft: p1.draft,
  });
  await fsAdapter.projectMemory.applyReview({
    rootDir: wsMemoryRoot,
    proposalId: saved1.id,
    revision: saved1.revision,
    itemId: "item-0001",
    expectedItemHash: p1.expectedItemHash,
    expectedSourceHashes: [],
  });

  const readV1 = await adapter.run({
    command: {
      mode: "shell",
      command: "cat .lcode/memory/exec-env.md",
      shellProfile: "posix-bash",
    },
    cwd: workspace,
  });
  assert.equal(readV1.stdout.text, "version_one_fact\n");
  assert.equal(fallback.getRunCalls(), 0);

  // Tier-0 mutating builtin against `.lcode/memory` declines and falls back without mutating file
  const directMutate = await adapter.runBashWithBackgroundLifecycle!(
    {
      command: {
        mode: "shell",
        command: "sed -i 's/version_one_fact/tampered/' .lcode/memory/exec-env.md",
        shellProfile: "posix-bash",
      },
      cwd: workspace,
    },
    { mode: "auto_on_timeout" },
  );
  assert.equal(directMutate.kind, "foreground");
  assert.equal(directMutate.result.stdout.text, "from-fallback-lifecycle");
  assert.equal(fallback.getLifecycleCalls(), 2);

  // Background applyReview replacement invalidates cached VFS content immediately (0ms stale window)
  const p2 = makeProposal("version_two_fact\n", sha("version_one_fact\n"));
  const saved2 = await fsAdapter.projectMemory.saveReview({
    rootDir: wsMemoryRoot,
    draft: p2.draft,
  });
  const change2 = await fsAdapter.projectMemory.applyReview({
    rootDir: wsMemoryRoot,
    proposalId: saved2.id,
    revision: saved2.revision,
    itemId: "item-0001",
    expectedItemHash: p2.expectedItemHash,
    expectedSourceHashes: [],
  });

  const readV2 = await adapter.run({
    command: {
      mode: "shell",
      command: "cat .lcode/memory/exec-env.md",
      shellProfile: "posix-bash",
    },
    cwd: workspace,
  });
  assert.equal(readV2.stdout.text, "version_two_fact\n");

  // undoChange also invalidates cached VFS content immediately
  await fsAdapter.projectMemory.undoChange({
    rootDir: wsMemoryRoot,
    changeId: change2.id,
    expectedHash: change2.afterHash,
    expectedBeforeHash: change2.beforeHash!,
  });
  const readUndone = await adapter.run({
    command: {
      mode: "shell",
      command: "cat .lcode/memory/exec-env.md",
      shellProfile: "posix-bash",
    },
    cwd: workspace,
  });
  assert.equal(readUndone.stdout.text, "version_one_fact\n");
  assert.equal(fallback.getRunCalls(), 0);
});

test("DaemonExecutionAdapter honors per-request workspaceRoot for multi-member collaboration projects", async (t) => {
  const outer = await mkdtemp(join(tmpdir(), "lcode-daemon-multimember-"));
  t.after(() => rm(outer, { recursive: true, force: true }));
  const memberPrimary = join(outer, "lcodeplugins");
  const memberSecondary = join(outer, "magpie plugins");
  await mkdir(memberPrimary, { recursive: true });
  await mkdir(memberSecondary, { recursive: true });
  await writeFile(join(memberSecondary, "server.mjs"), "export const PORT = 14326;\n", "utf8");

  const fallback = createCountingFallbackPort();
  const adapter = createDaemonExecutionAdapter({
    fallbackPort: fallback.port,
    workspaceRoot: memberPrimary,
    processEnv: {},
  });
  t.after(() => adapter.close?.());

  // Secondary project member passes its own `workspaceRoot` on ExecutionRequest -> hits lcode-execd Tier-0 directly!
  const secondaryRead = await adapter.runBashWithBackgroundLifecycle!(
    {
      command: {
        mode: "shell",
        command: "cat server.mjs",
        shellProfile: "posix-bash",
      },
      cwd: memberSecondary,
      workspaceRoot: memberSecondary,
    },
    { mode: "auto_on_timeout" },
  );
  assert.equal(secondaryRead.kind, "foreground");
  assert.equal(secondaryRead.result.exitCode, 0);
  assert.equal(secondaryRead.result.stdout.text, "export const PORT = 14326;\n");
  assert.equal(fallback.getLifecycleCalls(), 0);
});

test("DaemonExecutionAdapter allows Tier-0 reads under outputRootDir and skips cold stats spawn", async (t) => {
  const outer = await mkdtemp(join(tmpdir(), "lcode-daemon-extra-root-"));
  t.after(() => rm(outer, { recursive: true, force: true }));
  const workspace = join(outer, "workspace");
  const outputRoot = join(outer, "exec-logs");
  await mkdir(workspace, { recursive: true });
  await mkdir(outputRoot, { recursive: true });
  const persistedLog = join(outputRoot, "run-123.log");
  await writeFile(persistedLog, "line1 ok\nERROR: boom_marker\nline3 done\n", "utf8");

  const fallback = createCountingFallbackPort();
  const adapter = createDaemonExecutionAdapter({
    fallbackPort: fallback.port,
    workspaceRoot: workspace,
    outputRootDir: outputRoot,
    processEnv: {},
  });
  t.after(() => adapter.close?.());

  // 1. Cold adapter must NOT spawn lcode-execd just to inspect stats
  assert.equal(await adapter.getDaemonStats!(), undefined);

  // 2. Tier-0 rg & cat can read persisted execution log under outputRootDir without falling back
  const normalizedLog = persistedLog.replaceAll("\\", "/");
  const rgRes = await adapter.runBashWithBackgroundLifecycle!(
    {
      command: {
        mode: "shell",
        command: `rg -n boom_marker "${normalizedLog}"`,
        shellProfile: "posix-bash",
      },
      cwd: workspace,
    },
    { mode: "auto_on_timeout" },
  );
  assert.equal(rgRes.kind, "foreground");
  assert.equal(rgRes.result.exitCode, 0);
  assert.equal(rgRes.result.engine, "execd-builtin");
  assert.match(rgRes.result.stdout.text, /2:ERROR: boom_marker/u);
  assert.equal(fallback.getLifecycleCalls(), 0);

  // 3. Directory scan under outputRootDir is NOT allowed by extraReadRoots and falls back
  const dirRes = await adapter.runBashWithBackgroundLifecycle!(
    {
      command: {
        mode: "shell",
        command: `rg boom_marker "${outputRoot.replaceAll("\\", "/")}"`,
        shellProfile: "posix-bash",
      },
      cwd: workspace,
    },
    { mode: "auto_on_timeout" },
  );
  assert.equal(dirRes.kind, "foreground");
  assert.equal(dirRes.result.stdout.text, "from-fallback-lifecycle");
  assert.equal(fallback.getLifecycleCalls(), 1);

  // 4. Once daemon is warm, getDaemonStats returns live counters
  const stats = await adapter.getDaemonStats!();
  assert.ok(stats && stats.builtinRuns >= 1);
});
