import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { windowsPathToGitBashPath } from "@lcode/contracts";
import {
  executeBashHandler,
  isDaemonLifecycleBashCommand,
  isFastForegroundBashCommand,
} from "./bash-execution.js";
import { isGitRuntimeContextUnsafe } from "./bash-git-runtime-safety.js";
import { isRuntimeReadOnlyBashCommand } from "./bash-semantics.js";
import { readToolExecutionTelemetry } from "./tool-perf.js";

test("read-only Git classification requires a known cwd and valid repository metadata", async (t) => {
  assert.equal(isGitRuntimeContextUnsafe(undefined), true);
  const cwd = await mkdtemp(join(tmpdir(), "LCode-Git-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  assert.equal(isGitRuntimeContextUnsafe({ workingDirectory: cwd }), false);
  await mkdir(join(cwd, ".git"));
  assert.equal(isGitRuntimeContextUnsafe({ workingDirectory: cwd }), true);
  await Promise.all(["objects", "refs"].map((child) => mkdir(join(cwd, ".git", child))));
  await writeFile(join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
  assert.equal(isGitRuntimeContextUnsafe({ workingDirectory: cwd }), false);
});

test("static same-cwd cd keeps trusted read-only Git commands concurrent and fast-foreground eligible", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "LCode-Git-SameCwd-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await Promise.all(
    ["objects", "refs"].map((child) => mkdir(join(cwd, ".git", child), { recursive: true })),
  );
  await writeFile(join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
  const subdir = join(cwd, "nested");
  await mkdir(subdir);

  const shellCwd = process.platform === "win32" ? windowsPathToGitBashPath(cwd) : cwd;
  const shellSubdir = process.platform === "win32" ? windowsPathToGitBashPath(subdir) : subdir;
  const shellSelection = {
    dialect: process.platform === "win32" ? ("git-bash" as const) : ("posix" as const),
    executable: "bash",
    source: "auto" as const,
  };

  for (const command of [
    `cd "${shellCwd}" && git rev-parse HEAD`,
    `cd "${cwd}"\ngit status --short`,
    `cd . && git log -1 --grep="fix"`,
  ]) {
    assert.equal(
      isRuntimeReadOnlyBashCommand(command, { workingDirectory: cwd, workspaceRoot: cwd }),
      true,
      `expected read-only for: ${command}`,
    );
    assert.equal(
      isFastForegroundBashCommand({
        command,
        cwd,
        embeddedFindAndGrepActive: true,
        shellSelection,
        workspaceRoot: cwd,
      }),
      true,
      `expected fastForegroundEligible for: ${command}`,
    );
  }

  // Non-noop directory changes, cd -, pushd, or actual find/grep commands must still be rejected.
  for (const command of [
    `cd "${shellSubdir}" && git status --short`,
    `cd "${shellSubdir}" && git status --short && cd "${shellCwd}"`,
    "cd - && git rev-parse HEAD",
    `pushd "${shellCwd}" && git rev-parse HEAD`,
  ]) {
    assert.equal(
      isRuntimeReadOnlyBashCommand(command, { workingDirectory: cwd, workspaceRoot: cwd }),
      false,
      `expected non-readonly for directory-changing git command: ${command}`,
    );
    assert.equal(
      isFastForegroundBashCommand({
        command,
        cwd,
        embeddedFindAndGrepActive: true,
        shellSelection,
        workspaceRoot: cwd,
      }),
      false,
      `expected non-fastForegroundEligible for: ${command}`,
    );
  }

  assert.equal(
    isFastForegroundBashCommand({
      command: 'grep -n "version" package.json',
      cwd,
      embeddedFindAndGrepActive: true,
      shellSelection,
      workspaceRoot: cwd,
    }),
    false,
  );

  // Piped stdin-only POSIX grep (`git diff | grep -E ...`), non-Git subdir cd, and Windows Git Bash find remain fast-eligible.
  for (const fastCmd of [
    'git diff -- packages/a.ts | grep -E "^[-+].*(sha256|SKILL)" | head -20',
    `cd "${shellSubdir}" && ls -la`,
  ]) {
    assert.equal(
      isFastForegroundBashCommand({
        command: fastCmd,
        cwd,
        embeddedFindAndGrepActive: true,
        shellSelection,
        workspaceRoot: cwd,
      }),
      true,
      `expected fastForegroundEligible for piped grep / non-git cd: ${fastCmd}`,
    );
  }

  assert.equal(
    isFastForegroundBashCommand({
      command: 'find . -maxdepth 1 -name "*.ts"',
      cwd,
      embeddedFindAndGrepActive: true,
      shellSelection: {
        dialect: "git-bash",
        display: { name: "Git Bash" },
        source: "auto-detected",
      },
      workspaceRoot: cwd,
    }),
    true,
  );
  assert.equal(
    isFastForegroundBashCommand({
      command: 'find . -maxdepth 1 -name "*.ts"',
      cwd,
      embeddedFindAndGrepActive: true,
      shellSelection: { dialect: "posix", display: { name: "bash" }, source: "auto-detected" },
      workspaceRoot: cwd,
    }),
    false,
  );
});

test("isDaemonLifecycleBashCommand enables daemon lifecycle for standard foreground shells and records engine telemetry", async () => {
  assert.equal(
    isDaemonLifecycleBashCommand({
      runInBackground: false,
      shellSelection: {
        dialect: "git-bash",
        display: { name: "Git Bash" },
        source: "auto-detected",
      },
    }),
    true,
  );
  assert.equal(
    isDaemonLifecycleBashCommand({
      runInBackground: true,
      shellSelection: {
        dialect: "git-bash",
        display: { name: "Git Bash" },
        source: "auto-detected",
      },
    }),
    false,
  );
  assert.equal(
    isDaemonLifecycleBashCommand({
      runInBackground: false,
      shellSelection: { dialect: "fish", display: { name: "fish" }, source: "auto-detected" },
    }),
    false,
  );

  const now = new Date();
  const output = await executeBashHandler(
    { command: "echo ok", description: "probe" },
    {
      abortSignal: new AbortController().signal,
      sessionId: "sess_1" as never,
      toolCallId: "tc_1" as never,
      traceId: "tr_1" as never,
      turnId: "turn_1" as never,
      workingDirectory: process.cwd(),
      workspaceRoot: process.cwd(),
      bashShellSelection: {
        dialect: "git-bash",
        display: { name: "Git Bash" },
        source: "auto-detected",
      },
      executionPort: {
        run: async () => {
          throw new Error("should use lifecycle");
        },
        runBashWithBackgroundLifecycle: async (req) => {
          assert.equal(req.daemonLifecycleEligible, true);
          return {
            kind: "foreground",
            result: {
              status: "completed",
              exitCode: 0,
              stdout: { text: "ok\n", bytes: 3, truncated: false },
              stderr: { text: "", bytes: 0, truncated: false },
              durationMs: 2,
              timedOut: false,
              cancelled: false,
              startedAt: now,
              completedAt: now,
              engine: "execd-builtin",
            },
          };
        },
      },
    } as never,
    { defaultTimeoutMs: 300_000, maxTimeoutMs: 600_000 },
  );
  const perf = readToolExecutionTelemetry(output);
  assert.equal(perf?.detail?.kind, "command");
  if (perf?.detail?.kind === "command") {
    assert.equal(perf.detail.command.engine, "execd-builtin");
  }
});

test("read-only Git diff/log/show and rg/grep formatting flags are allowed without opening unsafe flags", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "LCode-Git-Flags-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await Promise.all(
    ["objects", "refs"].map((child) => mkdir(join(cwd, ".git", child), { recursive: true })),
  );
  await writeFile(join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");

  const allowedCommands = [
    "git diff --stat --stat-width=155 v6.4.6..HEAD",
    "git diff --stat=120 --color=never -U0 HEAD~1 HEAD",
    "git diff --unified=0 -w -b --no-prefix HEAD~1 HEAD -- src/index.ts",
    "git log --format=%h -p -U0 v6.4.6..HEAD | grep -Ei '^\\+.*token'",
    "git show --format=%h -U0 --color=never HEAD -- package.json",
    "git status --porcelain=v1",
    'rg -o -P --color=never --no-heading --max-columns=160 "foo" src',
    'grep --color -n "foo" package.json',
  ];
  for (const cmd of allowedCommands) {
    assert.equal(
      isRuntimeReadOnlyBashCommand(cmd, { workingDirectory: cwd, workspaceRoot: cwd }),
      true,
      `expected read-only command to be allowed: ${cmd}`,
    );
  }

  const rejectedCommands = [
    "git diff --unified=abc HEAD~1 HEAD",
    "git diff --ext-diff HEAD~1 HEAD",
    "git diff --output=leak.patch HEAD~1 HEAD",
    "git log -p --unified=notanumber HEAD",
  ];
  for (const cmd of rejectedCommands) {
    assert.equal(
      isRuntimeReadOnlyBashCommand(cmd, { workingDirectory: cwd, workspaceRoot: cwd }),
      false,
      `expected unsafe/malformed git flag to be rejected: ${cmd}`,
    );
  }
});
