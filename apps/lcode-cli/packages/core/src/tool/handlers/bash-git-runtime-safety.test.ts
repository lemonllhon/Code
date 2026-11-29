import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isGitRuntimeContextUnsafe } from "./bash-git-runtime-safety.js";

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
