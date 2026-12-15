import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  windowsPathToGitBashPath,
  type ExecutionBatchRequest,
  type ExecutionRequest,
} from "@lcode/contracts";
import { DEFAULT_BASH_TIMEOUT_POLICY } from "../bash-timeout-policy.js";
import { executeBashBatchHandler } from "./bash-batch-execution.js";
import {
  resolveBashBatchPermissionCapability,
  resolveBashBatchPermissionRulePolicy,
} from "./bash-batch-permission.js";
import {
  executeBashHandler,
  isDaemonLifecycleBashCommand,
  isFastForegroundBashCommand,
} from "./bash-execution.js";
import { isGitRuntimeContextUnsafe } from "./bash-git-runtime-safety.js";
import { isRuntimeReadOnlyBashCommand } from "./bash-semantics.js";
import { createGitToolEntry } from "./git.js";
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
    "git worktree add ../tmp-wt HEAD",
    "git worktree prune",
    "git ls-tree --format='%G?' HEAD",
    "git ls-tree --unknown-flag HEAD",
    "git -c core.pager=evil ls-tree HEAD",
    "git diff-tree -c HEAD",
    "git show-ref --unknown-flag",
  ];
  for (const cmd of rejectedCommands) {
    assert.equal(
      isRuntimeReadOnlyBashCommand(cmd, { workingDirectory: cwd, workspaceRoot: cwd }),
      false,
      `expected unsafe/malformed git flag to be rejected: ${cmd}`,
    );
  }

  const extendedAllowedCommands = [
    "git ls-tree -r --name-only HEAD -- 'apps/lcode-cli/*AGENTS.md'",
    "git ls-tree v6.4.4 -- packages/shared/src/index.ts",
    "git ls-tree --abbrev=8 --full-tree --format='%(path)' HEAD",
    "git show-ref --tags --heads --verify refs/tags/v6.4.8",
    "git show-ref --hash=12 --dereference --tags",
    "git diff-tree --no-commit-id --name-only -r HEAD",
    "git diff-tree --cc --stat-width=120 --word-diff=plain HEAD",
    "git worktree list --porcelain",
    "git rev-parse --short --verify HEAD",
    "git rev-parse --short=12 HEAD",
    "git log -p --word-diff=plain --decorate=short -n 3",
    "git stash show --word-diff=color --color-words",
    "git branch --color=never --list",
    "git status -u --short",
  ];
  for (const cmd of extendedAllowedCommands) {
    assert.equal(
      isRuntimeReadOnlyBashCommand(cmd, { workingDirectory: cwd, workspaceRoot: cwd }),
      true,
      `expected extended read-only git command to be allowed: ${cmd}`,
    );
  }
});

test("Bash, BashBatch, and Git tools tag strictly read-only executions with readOnly: true for LSP preservation", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "LCode-ReadOnly-Hint-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, ".git", "objects"), { recursive: true });
  await mkdir(join(cwd, ".git", "refs"), { recursive: true });
  await writeFile(join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");

  const runRequests: ExecutionRequest[] = [];
  const batchRequests: ExecutionBatchRequest[] = [];
  const okResult = () => ({
    status: "completed" as const,
    exitCode: 0,
    stdout: { text: "ok\n", bytes: 3, truncated: false },
    stderr: { text: "", bytes: 0, truncated: false },
    durationMs: 1,
    timedOut: false,
    cancelled: false,
    startedAt: new Date(),
    completedAt: new Date(),
  });
  const executionPort = {
    run: async (req: ExecutionRequest) => {
      runRequests.push(req);
      return okResult();
    },
    runBatch: async (req: ExecutionBatchRequest) => {
      batchRequests.push(req);
      return {
        durationMs: 1,
        results: req.jobs.map((job) => ({
          id: job.id,
          command: job.command,
          skipped: false,
          result: okResult(),
        })),
      };
    },
  };
  const baseContext = {
    toolCallId: "tc-ro",
    traceId: "trace-ro",
    spanId: "span-ro",
    sessionId: "sess-ro",
    turnId: "turn-ro",
    workingDirectory: cwd,
    workspaceRoot: cwd,
    abortSignal: new AbortController().signal,
    bashShellSelection: {
      dialect: "posix" as const,
      source: "auto-detected" as const,
      display: { name: "bash" },
    },
    executionPort,
  } as never;

  await executeBashHandler(
    { command: "git ls-tree -r --name-only HEAD" },
    baseContext,
    DEFAULT_BASH_TIMEOUT_POLICY,
  );
  await executeBashHandler(
    { command: "touch mutated.txt" },
    baseContext,
    DEFAULT_BASH_TIMEOUT_POLICY,
  );
  assert.equal(runRequests[0]?.readOnly, true);
  assert.equal(runRequests[1]?.readOnly, undefined);

  await executeBashBatchHandler(
    { cmds: ["git status --short", "git show-ref --tags"] },
    baseContext,
    DEFAULT_BASH_TIMEOUT_POLICY,
  );
  await executeBashBatchHandler(
    { cmds: ["git status --short", "touch mutated.txt"] },
    baseContext,
    DEFAULT_BASH_TIMEOUT_POLICY,
  );
  assert.equal(batchRequests[0]?.readOnly, true);
  assert.equal(batchRequests[1]?.readOnly, undefined);

  const gitTool = createGitToolEntry();
  await gitTool.handler({ action: "ls-remote", remote: "origin" }, baseContext);
  await gitTool.handler({ action: "fetch", remote: "origin" }, baseContext);
  assert.equal(runRequests[2]?.readOnly, true);
  assert.equal(runRequests[3]?.readOnly, undefined);

  // 回退逐条 run() 路径也按单条命令独立标记 readOnly。
  const fallbackContext = {
    ...baseContext,
    executionPort: { run: executionPort.run },
  } as never;
  await executeBashBatchHandler(
    { cmds: ["git worktree list --porcelain", "touch mutated-fallback.txt"] },
    fallbackContext,
    DEFAULT_BASH_TIMEOUT_POLICY,
  );
  const fallbackReadOnly = runRequests.slice(4);
  assert.equal(
    fallbackReadOnly.find(
      (req) => req.command.mode === "shell" && req.command.command.includes("worktree list"),
    )?.readOnly,
    true,
  );
  assert.equal(
    fallbackReadOnly.find(
      (req) => req.command.mode === "shell" && req.command.command.includes("mutated-fallback"),
    )?.readOnly,
    undefined,
  );
});

test("Git batch permissions use the actual batch and job directories", async (t) => {
  const ws = await mkdtemp(join(tmpdir(), "LCode-Batch-Cwd-"));
  t.after(() => rm(ws, { recursive: true, force: true }));
  await mkdir(join(ws, "sub", "invalid", ".git"), { recursive: true });
  const ctx = { workingDirectory: ws, workspaceRoot: ws };
  const cmd = "git -C . status --short";
  const safe = { cwd: "sub", jobs: [{ id: "check", cmd, cwd: "." }] };
  assert.equal(resolveBashBatchPermissionCapability(safe, ctx)?.readOnly, true);
  assert.equal(resolveBashBatchPermissionRulePolicy(safe, ctx)?.evaluateRules("allow", []), true);
  for (const input of [
    { cwd: "sub/invalid", cmds: [cmd] },
    { cwd: "sub", jobs: [{ id: "check", cmd, cwd: "invalid" }] },
  ]) {
    assert.equal(resolveBashBatchPermissionCapability(input, ctx), undefined);
    assert.equal(
      resolveBashBatchPermissionRulePolicy(input, ctx)?.evaluateRules("allow", []),
      false,
    );
  }
});

test("Git directory checks reject ambiguous parent traversal and out-of-scope intermediate targets", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "LCode-Git-Boundary-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ws = join(root, "workspace");
  const other = join(root, "outside", "child");
  await mkdir(ws);
  await mkdir(other, { recursive: true });
  await symlink(other, join(ws, "link"), process.platform === "win32" ? "junction" : "dir");
  const ctx = { workingDirectory: ws, workspaceRoot: ws };
  for (const cmd of [
    "git -C link/.. status",
    "git -C link -C .. status",
    "git -C .. -C workspace status",
  ]) {
    assert.equal(isRuntimeReadOnlyBashCommand(cmd, ctx), false);
  }
});

test("in-workspace git -C read-only commands are permitted in Bash and Plan-mode BashBatch while outside or unsafe -C is denied", async (t) => {
  const outer = await mkdtemp(join(tmpdir(), "LCode-Git-DashC-"));
  t.after(() => rm(outer, { recursive: true, force: true }));
  const ws = join(outer, "workspace");
  const sub = join(ws, "packages", "sub");
  const outside = join(outer, "outside");
  await mkdir(sub, { recursive: true });
  await mkdir(outside, { recursive: true });
  await Promise.all(
    ["objects", "refs"].map((child) => mkdir(join(ws, ".git", child), { recursive: true })),
  );
  await writeFile(join(ws, ".git", "HEAD"), "ref: refs/heads/main\n");
  await Promise.all(
    ["objects", "refs"].map((child) => mkdir(join(outside, ".git", child), { recursive: true })),
  );
  await writeFile(join(outside, ".git", "HEAD"), "ref: refs/heads/main\n");

  const forwardWs = ws.replace(/\\/g, "/");
  const forwardSub = sub.replace(/\\/g, "/");
  const forwardOutside = outside.replace(/\\/g, "/");
  const ctx = { workingDirectory: ws, workspaceRoot: ws };

  for (const cmd of [
    `git -C "${forwardWs}" rev-parse --short=8 HEAD`,
    `git -C "${forwardSub}" status --short`,
    `git -C . diff --stat`,
  ]) {
    assert.equal(isRuntimeReadOnlyBashCommand(cmd, ctx), true, `expected read-only: ${cmd}`);
  }

  for (const unsafeCmd of [
    `git -C "${forwardOutside}" rev-parse HEAD`,
    `git -C .. rev-parse HEAD`,
    `git -C "${forwardWs}" commit -m "nope"`,
    `git -c core.pager=cat -C "${forwardWs}" status`,
  ]) {
    assert.equal(
      isRuntimeReadOnlyBashCommand(unsafeCmd, ctx),
      false,
      `expected denied: ${unsafeCmd}`,
    );
  }
});
