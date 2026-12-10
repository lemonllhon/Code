import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { windowsPathToGitBashPath } from "@lcode/contracts";
import { isFastForegroundBashCommand } from "./bash-execution.js";
import { isGitRuntimeContextUnsafe } from "./bash-git-runtime-safety.js";
import { isRuntimeReadOnlyBashCommand } from "./bash-semantics.js";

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
  await Promise.all(["objects", "refs"].map((child) => mkdir(join(cwd, ".git", child), { recursive: true })));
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
});
