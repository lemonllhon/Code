import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { executionIntentSchema, projectContextForDefinition } from "@lcode/shared";
import { executionSetFixture } from "./adapters/testFixture.js";
import { createProjectExecutionSetService } from "./node.js";

test("explicit per-repository branches start at selected bases and replay preserves names", async (t) => {
  const f = await executionSetFixture(t);
  const projectContext = projectContextForDefinition(
    {
      id: "names",
      name: "Names",
      primaryFolderPath: f.repositories[0]!,
      sourceFolderPaths: f.repositories,
    },
    { workspacePath: f.repositories[0]! },
  );
  const options = { dataDir: join(f.root, "sets"), worktrees: f.worktrees };
  const input = {
    recoveryVersion: 1 as const,
    operationId: "named",
    name: "Feature",
    projectContext,
    baseRefs: Object.fromEntries(projectContext.members.map((member) => [member.memberId, "main"])),
    branchNames: Object.fromEntries(
      projectContext.members.map((member, index) => [member.memberId, index ? "cc" : "xx"]),
    ),
  };
  const owner = createProjectExecutionSetService(options);
  const set = await owner.prepare(input);
  assert.equal(set.status, "ready", set.error);
  const views = await owner.bindings({ ...set.origin, executionSetId: set.id });
  for (const view of views) {
    const binding = view.binding!;
    const index = f.repositories.indexOf(binding.repositoryRoot);
    assert.equal(binding.branch, index ? "cc" : "xx");
    assert.equal(
      await f.command(binding.checkoutPath, "symbolic-ref", "--short", "HEAD"),
      binding.branch,
    );
    assert.equal(
      await f.command(binding.checkoutPath, "rev-parse", "HEAD"),
      await f.command(binding.repositoryRoot, "rev-parse", "main"),
    );
    assert.equal(
      await f.command(binding.repositoryRoot, "symbolic-ref", "--short", "HEAD"),
      "main",
    );
  }
  const restarted = createProjectExecutionSetService(options);
  assert.deepEqual((await restarted.prepare(input)).repositories, set.repositories);
  await assert.rejects(
    restarted.prepare({
      ...input,
      branchNames: { ...input.branchNames, [projectContext.members[0]!.memberId]: "changed" },
    }),
    /reused/,
  );
  const conflict = await owner.prepare({ ...input, operationId: "conflict" });
  assert.equal(conflict.status, "failed");
  assert.match(conflict.error!, /branch already exists/);
});

test("same-repository members share one requested name and reject conflicting or foreign choices", async (t) => {
  const f = await executionSetFixture(t);
  const front = f.repositories[0]!;
  const child = join(front, "child");
  await mkdir(child);
  await writeFile(join(child, "file.txt"), "tracked");
  await f.command(front, "add", ".");
  await f.command(front, "commit", "-m", "child");
  const projectContext = projectContextForDefinition(
    { id: "same", name: "Same", primaryFolderPath: front, sourceFolderPaths: [front, child] },
    { workspacePath: front },
  );
  const owner = createProjectExecutionSetService({
    dataDir: join(f.root, "sets"),
    worktrees: f.worktrees,
  });
  const [a, b] = projectContext.members.map((member) => member.memberId);
  const input = { name: "Shared", projectContext };
  const conflict = await owner.prepare({
    ...input,
    operationId: "conflicting",
    branchNames: { [a!]: "xx", [b!]: "cc" },
  });
  assert.equal(conflict.status, "failed");
  assert.match(conflict.error!, /one new branch name/);
  const recoveryConflict = await owner.prepare({
    ...input,
    operationId: "recovery-conflicting",
    recoveryVersion: 1,
    branchNames: { [a!]: "xx", [b!]: "cc" },
  });
  assert.equal(recoveryConflict.status, "failed");
  assert.match(recoveryConflict.error!, /one new branch name/);
  const foreign = await owner.prepare({
    ...input,
    operationId: "foreign",
    branchNames: { unknown: "xx" },
  });
  assert.match(foreign.error!, /does not belong/);
  assert.equal((await f.worktrees.list({ workspacePath: front })).length, 0);
  const valid = await owner.prepare({
    ...input,
    operationId: "same-name",
    branchNames: { [a!]: "xx", [b!]: "xx" },
  });
  assert.equal(valid.status, "ready", valid.error);
  assert.equal(valid.repositories.length, 1);
  assert.equal(valid.repositories[0]!.branchName, "xx");
});

test("execution intent distinguishes immutable new names from existing bases and bindings", () => {
  assert.equal(
    executionIntentSchema.parse({ mode: "worktree", baseRef: "main", branchName: "xx" }).branchName,
    "xx",
  );
  for (const branchName of ["HEAD", "@{-1}", "bad..ref", "bad name", "-flag", "a.lock", "a//b"])
    assert.equal(
      executionIntentSchema.safeParse({ mode: "worktree", branchName }).success,
      false,
      branchName,
    );
  for (const intent of [
    { mode: "local", branchName: "xx" },
    { mode: "worktree", collaboration: true, branchName: "xx" },
    { mode: "worktree", branchNames: { member: "xx" } },
    {
      mode: "worktree",
      collaboration: true,
      executionSetId: "a".repeat(32),
      branchNames: { member: "xx" },
    },
  ])
    assert.equal(executionIntentSchema.safeParse(intent).success, false);
});

test("concurrent execution sets cannot reserve the same explicit branch", async (t) => {
  const f = await executionSetFixture(t);
  const front = f.repositories[0]!;
  const projectContext = projectContextForDefinition(
    { id: "race", name: "Race", primaryFolderPath: front, sourceFolderPaths: [front] },
    { workspacePath: front },
  );
  const owner = createProjectExecutionSetService({
    dataDir: join(f.root, "sets"),
    worktrees: f.worktrees,
  });
  const input = {
    name: "Race",
    projectContext,
    branchNames: { [projectContext.members[0]!.memberId]: "xx" },
  };
  const results = await Promise.all(
    ["a", "b"].map((operationId) => owner.prepare({ ...input, operationId })),
  );
  assert.deepEqual(results.map((set) => set.status).sort(), ["failed", "ready"]);
  assert.match(results.find((set) => set.status === "failed")!.error!, /branch already exists/);
  assert.equal(
    (await f.worktrees.list({ workspacePath: front })).filter((binding) => binding.branch === "xx")
      .length,
    1,
  );
});
