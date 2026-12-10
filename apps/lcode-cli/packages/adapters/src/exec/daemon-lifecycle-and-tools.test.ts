import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExecutionPort, ExecutionResult } from "@lcode/contracts";
import { resolveTrustedRipgrepBinaryPath } from "../fs/ripgrep-binary-resolver.js";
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
