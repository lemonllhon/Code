import assert from "node:assert/strict";
import test from "node:test";
import type { ToolExecutionContext } from "../types.js";
import { DEFAULT_BASH_TIMEOUT_POLICY } from "../bash-timeout-policy.js";
import { executeBashBatchHandler } from "./bash-batch-execution.js";
import { executeBashHandler } from "./bash-execution.js";

const switchAndCheck =
  "git switch -c refactor/example HEAD && git status --short --branch && git rev-list --left-right --count main...HEAD";
const guidance = /managed worktree.*git branch <name> HEAD/i;

function fixture(isManagedWorktree: boolean, nativeBatch = true) {
  const dispatched: string[] = [];
  const run = async () => {
    dispatched.push("run");
    return {
      status: "completed",
      exitCode: 0,
      stdout: { text: "", bytes: 0, truncated: false },
      stderr: { text: "", bytes: 0, truncated: false },
      durationMs: 1,
      timedOut: false,
      cancelled: false,
      startedAt: new Date(),
      completedAt: new Date(),
    };
  };
  const context = {
    toolCallId: "worktree-branch-test",
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    abortSignal: new AbortController().signal,
    isManagedWorktree,
    executionPort: {
      run,
      runBashWithBackgroundLifecycle: async () => ({ kind: "foreground", result: await run() }),
      ...(nativeBatch
        ? {
            runBatch: async () => {
              dispatched.push("batch");
              throw new Error("Unexpected batch dispatch");
            },
          }
        : {}),
    },
  } as unknown as ToolExecutionContext;
  return {
    dispatched,
    bash: (command: string, background = false) =>
      executeBashHandler(
        { command, run_in_background: background },
        context,
        DEFAULT_BASH_TIMEOUT_POLICY,
      ),
    batch: (cmds: string[]) =>
      executeBashBatchHandler({ cmds }, context, DEFAULT_BASH_TIMEOUT_POLICY),
  };
}

test("managed Bash refuses branch changes before any foreground or background dispatch", async () => {
  const { bash, dispatched } = fixture(true);
  for (const command of [
    switchAndCheck,
    "git status && git checkout -b feature HEAD",
    "git checkout -B feature",
    "git checkout other --",
    "git checkout --detach HEAD",
    "git checkout -d",
    "git checkout --orphan new",
    "git checkout -",
    "git -C . -c color.ui=false switch main",
    'command "git.exe" switch --detach HEAD',
    "env LANG=C git branch -m feature",
    "git branch --move old new",
    "git branch -M main",
    "git symbolic-ref HEAD refs/heads/other",
  ]) {
    await assert.rejects(bash(command), guidance, command);
  }
  await assert.rejects(bash("echo before; git switch -c other", true), guidance);
  assert.deepEqual(dispatched, []);
});

test("managed BashBatch preflights every job before either batch or fallback dispatch", async () => {
  for (const native of [true, false]) {
    const { batch, dispatched } = fixture(true, native);
    await assert.rejects(batch(["echo before", "git checkout -b other", "echo after"]), guidance);
    assert.deepEqual(dispatched, []);
  }
});

test("managed Bash permits queries, branch creation and explicit file checkout", async () => {
  const { bash, dispatched } = fixture(true);
  const allowed = [
    "git status --short && git branch --show-current",
    "git branch feature HEAD",
    "git checkout -- file.txt",
    "git checkout HEAD -- 'path with spaces'",
    "git checkout --ours file.txt",
    "git checkout .",
    "git checkout ./file.txt",
    "git checkout --pathspec-from-file=files.txt",
    "git switch --help",
    "git --help switch",
    "git symbolic-ref --short HEAD",
    "timeout 10 echo git switch main",
    "echo 'git switch -c feature'",
    "git log --grep='git checkout other'",
  ];
  for (const command of allowed) await bash(command);
  assert.deepEqual(
    dispatched,
    allowed.map(() => "run"),
  );
});

test("ordinary Bash retains branch switching behavior", async () => {
  const { bash, dispatched } = fixture(false);
  await bash(switchAndCheck);
  await bash("git checkout -b feature");
  assert.deepEqual(dispatched, ["run", "run"]);
});
