import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isFileSystemPortError, type ExecutionPort, type ExecutionResult } from "@lcode/contracts";
import { createNodeFileSystemAdapter } from "../fs/index.js";
import { resolveTrustedRipgrepBinaryPath } from "../fs/ripgrep-binary-resolver.js";
import { SEARCH_MAX_FILE_BYTES } from "../fs/search-bounds.js";
import { createDaemonExecutionAdapter } from "./index.js";

function createNeverCalledFallbackPort(): {
  port: ExecutionPort;
  getCalls: () => number;
} {
  let calls = 0;
  const dummy = (): ExecutionResult => {
    const now = new Date();
    return {
      status: "completed",
      exitCode: 0,
      stdout: { text: "fallback", bytes: 8, truncated: false },
      stderr: { text: "", bytes: 0, truncated: false },
      durationMs: 1,
      timedOut: false,
      cancelled: false,
      startedAt: now,
      completedAt: now,
      engine: "node",
    };
  };
  return {
    getCalls: () => calls,
    port: {
      async run() {
        calls += 1;
        return dummy();
      },
      async runBashWithBackgroundLifecycle() {
        calls += 1;
        return { kind: "foreground", result: dummy() };
      },
    },
  };
}

test("Tier-0 sha256sum | cut pipeline executes in-process with engine=execd-builtin", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "lcode-execd-sha256-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));

  const payload = "deterministic release payload\nline 2\n";
  await writeFile(join(workspace, "manifest.txt"), payload, "utf8");
  const expectedSha = createHash("sha256").update(payload).digest("hex");

  const fallback = createNeverCalledFallbackPort();
  const adapter = createDaemonExecutionAdapter({
    fallbackPort: fallback.port,
    workspaceRoot: workspace,
    processEnv: {},
  });
  t.after(() => adapter.close?.());

  const res = await adapter.runBashWithBackgroundLifecycle!(
    {
      command: {
        mode: "shell",
        command: "sha256sum manifest.txt | cut -d' ' -f1",
        shellProfile: "posix-bash",
      },
      cwd: workspace,
    },
    { mode: "auto_on_timeout" },
  );
  assert.equal(res.kind, "foreground");
  assert.equal(res.result.engine, "execd-builtin");
  assert.equal(res.result.stdout.text.trim(), expectedSha);
  assert.equal(fallback.getCalls(), 0);
});

test("daemonLifecycleEligible runs external scripts, merges stderr, captures cwd on exit 0 only, and avoids disk logs", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-execd-lifecycle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, "workspace");
  const subdir = join(workspace, "subpkg");
  const outDir = join(root, "exec-out");
  await mkdir(subdir, { recursive: true });

  const fallback = createNeverCalledFallbackPort();
  const adapter = createDaemonExecutionAdapter({
    fallbackPort: fallback.port,
    outputRootDir: outDir,
    workspaceRoot: workspace,
  });
  t.after(() => adapter.close?.());

  const nodeBin = process.execPath.replaceAll("\\", "/");
  const okRes = await adapter.runBashWithBackgroundLifecycle!(
    {
      command: {
        mode: "shell",
        command: `cd subpkg && "${nodeBin}" -e "process.stdout.write('OUT1\\n'); process.stderr.write('ERR1\\n');"`,
        shellProfile: "posix-bash",
      },
      cwd: workspace,
      workspaceRoot: workspace,
      captureCwdAfterSuccess: true,
      daemonLifecycleEligible: true,
      trace: { traceId: "tr1", sessionId: "sess_fg" } as never,
    },
    { mode: "auto_on_timeout" },
  );
  assert.equal(okRes.kind, "foreground");
  assert.equal(okRes.result.engine, "execd-external");
  assert.equal(okRes.result.exitCode, 0);
  assert.match(okRes.result.stdout.text, /OUT1/);
  assert.match(okRes.result.stdout.text, /ERR1/);
  assert.equal(okRes.result.stderr.text, "");
  assert.ok(
    okRes.result.resolvedCwd?.toLowerCase().endsWith("subpkg"),
    `expected resolvedCwd to end with subpkg, got ${okRes.result.resolvedCwd}`,
  );
  assert.equal(
    existsSync(join(outDir, "sess_fg")),
    false,
    "short foreground command must not leave persisted log files on disk",
  );

  // Non-zero exit must NOT capture cwd
  const failRes = await adapter.runBashWithBackgroundLifecycle!(
    {
      command: {
        mode: "shell",
        command: `cd subpkg && "${nodeBin}" -e "process.exit(3)"`,
        shellProfile: "posix-bash",
      },
      cwd: workspace,
      workspaceRoot: workspace,
      captureCwdAfterSuccess: true,
      daemonLifecycleEligible: true,
    },
    { mode: "auto_on_timeout" },
  );
  assert.equal(failRes.kind, "foreground");
  assert.equal(failRes.result.exitCode, 3);
  assert.equal(failRes.result.resolvedCwd, undefined);
  assert.equal(fallback.getCalls(), 0);
});

test("daemonLifecycleEligible promotes timed-out foreground Bash to live persisted background task and supports cancel", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-execd-autobg-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, "ws");
  const outDir = join(root, "out");
  await mkdir(workspace, { recursive: true });

  const fallback = createNeverCalledFallbackPort();
  const adapter = createDaemonExecutionAdapter({
    fallbackPort: fallback.port,
    outputRootDir: outDir,
    workspaceRoot: workspace,
  });
  t.after(() => adapter.close?.());

  const turnAbort = new AbortController();
  const nodeBin = process.execPath.replaceAll("\\", "/");
  const script =
    "process.stdout.write('BOOT_READY\\n'); setInterval(() => process.stdout.write('TICK\\n'), 60);";

  const lifecycleOut = await adapter.runBashWithBackgroundLifecycle!(
    {
      command: {
        mode: "shell",
        command: `"${nodeBin}" -e "${script}"`,
        shellProfile: "posix-bash",
      },
      cwd: workspace,
      workspaceRoot: workspace,
      timeoutMs: 180,
      daemonLifecycleEligible: true,
      trace: { traceId: "tr_bg", sessionId: "sess_bg" } as never,
    },
    { mode: "auto_on_timeout" },
    { signal: turnAbort.signal },
  );

  assert.equal(lifecycleOut.kind, "backgrounded");
  if (lifecycleOut.kind !== "backgrounded") return;
  assert.equal(fallback.getCalls(), 0);
  assert.ok(lifecycleOut.task.outputPath);

  // Parent turn ending/aborting after promotion must NOT cancel the promoted background task
  turnAbort.abort();

  let liveText = "";
  for (let i = 0; i < 30; i += 1) {
    const read = await adapter.readBackgroundBashOutput!(lifecycleOut.task.taskId, "sess_bg");
    if (read.kind === "output" && read.output.includes("BOOT_READY")) {
      liveText = read.output;
      break;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.match(liveText, /BOOT_READY/);

  const filesOnDisk = await readdir(join(outDir, "sess_bg"));
  assert.ok(filesOnDisk.length >= 1, "promoted task must flush live output to disk");

  await adapter.cancelBackgroundTask!(lifecycleOut.task.taskId);
  const settled = await adapter.waitForBackgroundTask!(lifecycleOut.task.taskId);
  assert.equal(settled?.status, "cancelled");
  assert.equal(settled?.result?.cancelled, true);
});

test("resolveTrustedRipgrepBinaryPath rejects relative env paths and discovers bundled native rg", () => {
  assert.equal(resolveTrustedRipgrepBinaryPath({ LCODE_RG_BINARY: "rg.exe" }), undefined);
  const discovered = resolveTrustedRipgrepBinaryPath({});
  if (discovered) {
    assert.equal(existsSync(discovered), true);
  }
});

test("NodeFileSystemAdapter VFS nativeSearch matches ripgrep Glob/Grep semantics with 0ms write-through invalidation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-vfs-search-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  await mkdir(join(dir, ".git"), { recursive: true });
  await writeFile(join(dir, ".git", "hidden.ts"), "needle\n");
  await writeFile(join(dir, ".ignore"), "*.generated.ts\n");
  const oldFile = join(dir, "old.ts");
  const newFile = join(dir, "new.ts");
  const ignoredFile = join(dir, "skip.generated.ts");
  await writeFile(oldFile, "before\nneedle needle\nafter\nneedle\n");
  await writeFile(newFile, "export class TargetService {}\n");
  await writeFile(ignoredFile, "needle\n");
  await utimes(oldFile, new Date(1_000), new Date(1_000));
  await utimes(newFile, new Date(5_000), new Date(5_000));

  const exec = createDaemonExecutionAdapter({ workspaceRoot: dir, processEnv: {} });
  t.after(() => exec.close?.());
  const fsAdapter = createNodeFileSystemAdapter({
    onPathsMutated: (paths) => exec.invalidatePaths?.(paths),
    nativeSearch: exec,
  });

  const glob1 = await fsAdapter.searchFiles({ path: dir, pattern: "*.{ts,js}" });
  assert.deepEqual(glob1.files, [newFile, oldFile]);

  const addedFile = join(dir, "added.ts");
  await fsAdapter.writeTextFile({ path: addedFile, content: "export const fresh = 'needle';\n" });
  const glob2 = await fsAdapter.searchFiles({ path: dir, pattern: "*.ts" });
  assert.equal(glob2.files[0], addedFile, "write-through invalidation must expose new file in 0ms");

  // Binary file with .ts extension must be skipped by content Grep
  await fsAdapter.writeTextFile({ path: join(dir, "bin.ts"), content: "needle\0binary" });

  const countRes = await fsAdapter.searchText({
    path: dir,
    pattern: "needle",
    type: "ts",
    outputMode: "count",
  });
  assert.equal(countRes.numMatches, 3);

  const ctxRes = await fsAdapter.searchText({
    path: oldFile,
    pattern: "needle",
    outputMode: "content",
    onlyMatching: true,
    context: 1,
  });
  assert.equal(ctxRes.entries.length, 5);
  assert.equal(ctxRes.numMatches, 2);

  const multiRes = await fsAdapter.searchText({
    path: oldFile,
    pattern: "needle\\nafter",
    multiline: true,
    onlyMatching: true,
    outputMode: "content",
  });
  assert.deepEqual(
    multiRes.entries.map((e) => e.text),
    ["needle", "after"],
  );

  // Explicit ignored file target must bypass .ignore rules, while invalid regex & >8MiB explicit file reject
  const explicitIgnored = await fsAdapter.searchText({ path: ignoredFile, pattern: "needle" });
  assert.deepEqual(explicitIgnored.files, [ignoredFile]);
  await assert.rejects(
    fsAdapter.searchText({ path: oldFile, pattern: "[" }),
    (err: unknown) => isFileSystemPortError(err) && err.code === "invalid_pattern",
  );
  const hugeFile = join(dir, "huge.txt");
  await writeFile(hugeFile, Buffer.alloc(SEARCH_MAX_FILE_BYTES + 1, 97));
  await assert.rejects(fsAdapter.searchText({ path: hugeFile, pattern: "a" }), /bounded Read ranges/);
});

test("Hybrid mixed-chain short-circuit, prefix execution, CR progress compaction, and getDaemonStats", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-execd-hyb-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "cfg.txt"), "FEATURE_A=1\n", "utf8");

  const fallback = createNeverCalledFallbackPort();
  const exec = createDaemonExecutionAdapter({
    fallbackPort: fallback.port,
    workspaceRoot: dir,
  });
  t.after(() => exec.close?.());

  // 1. Short-circuit eliminates external spawn completely (0ms Builtin!)
  const sc = await exec.runBashWithBackgroundLifecycle!(
    {
      command: {
        mode: "shell",
        command: "rg -q NONEXISTENT_TOKEN cfg.txt && definitely_missing_binary_xyz",
        shellProfile: "posix-bash",
      },
      cwd: dir,
      workspaceRoot: dir,
      daemonLifecycleEligible: true,
    },
    { mode: "auto_on_timeout" },
  );
  assert.equal(sc.kind, "foreground");
  assert.equal(sc.result.engine, "execd-builtin");
  assert.equal(sc.result.exitCode, 1);

  // 2. Hybrid prefix executes mkdir + cd in Tier-0 and runs external node with CR spinner compaction
  const nodeBin = process.execPath.replaceAll("\\", "/");
  const spinnerScript =
    "for (let i = 0; i < 1500; i++) process.stdout.write('Progress ' + i + '/1500...\\r'); process.stdout.write('Done 1500/1500\\n');";
  const hyb = await exec.runBashWithBackgroundLifecycle!(
    {
      command: {
        mode: "shell",
        command: `mkdir -p nested_out && cd nested_out && echo PREFIX_OK && "${nodeBin}" -e "${spinnerScript}"`,
        shellProfile: "posix-bash",
      },
      cwd: dir,
      workspaceRoot: dir,
      daemonLifecycleEligible: true,
    },
    { mode: "auto_on_timeout" },
  );
  assert.equal(hyb.kind, "foreground");
  assert.equal(hyb.result.exitCode, 0);
  assert.equal(hyb.result.stdout.truncated, false, "40KB+ CR overwrites must compact below 30KB");
  assert.match(hyb.result.stdout.text, /PREFIX_OK/);
  assert.match(hyb.result.stdout.text, /Done 1500\/1500/);
  assert.doesNotMatch(hyb.result.stdout.text, /Progress 10\//);

  const stats = await exec.getDaemonStats!();
  assert.ok(stats);
  assert.ok(stats.vfsMaxBytes >= 32 * 1024 * 1024);
  assert.ok(stats.hybridPrefixRuns >= 1);
  assert.equal(fallback.getCalls(), 0);
});
