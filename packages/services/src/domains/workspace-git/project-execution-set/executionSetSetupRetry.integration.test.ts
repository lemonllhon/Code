import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { projectContextForDefinition } from "@lcode/shared";
import { createWorktreeService } from "#src/domains/workspace-git/worktree/node.js";
import { executionSetFixture } from "./adapters/testFixture.js";
import { createProjectExecutionSetService } from "./node.js";

test("explicit set retry resumes failed dependency setup after restart without reinstalling ready repositories", async (t) => {
  const f = await executionSetFixture(t);
  for (const repo of f.repositories) {
    await writeFile(join(repo, "package.json"), JSON.stringify({ private: true }));
    await writeFile(join(repo, "package-lock.json"), "{}");
    await f.command(repo, "add", ".");
    await f.command(repo, "commit", "-m", "dependency detection fixture");
  }
  const calls: string[] = [];
  const worktreeOptions = {
    ...f.options,
    validate: async (cwd: string, command: string) => {
      assert.equal(command, "npm ci");
      calls.push(cwd);
      return calls.length === 2
        ? { exitCode: 1, output: "npm error code ERESOLVE\nnpm error fixture conflict" }
        : { exitCode: 0, output: "dependencies ready" };
    },
  };
  const options = {
    dataDir: join(f.root, "sets"),
    worktrees: createWorktreeService(worktreeOptions),
  };
  const owner = createProjectExecutionSetService(options);
  const input = {
    operationId: "prepare",
    name: "React frontend collaboration",
    projectContext: projectContextForDefinition(
      {
        id: "project",
        name: "Project",
        primaryFolderPath: f.repositories[0]!,
        sourceFolderPaths: f.repositories,
      },
      { workspacePath: f.repositories[0]! },
    ),
  };
  const branchNames = Object.fromEntries(
    input.projectContext.members.map((member, index) => [member.memberId, index ? "cc" : "xx"]),
  );
  const namedInput = { ...input, branchNames };
  const failed = await owner.prepare(namedInput);
  const target = { ...failed.origin, executionSetId: failed.id };
  assert.equal(failed.status, "failed");
  assert.deepEqual(
    failed.repositories.map((repo) => repo.status),
    ["ready", "failed"],
  );
  assert.match(failed.error!, /npm error code ERESOLVE/);
  const before = await owner.bindings(target);
  assert.match(before[1]?.binding?.preparation?.log ?? "", /fixture conflict/);
  assert.equal(before[1]?.binding?.setup?.nextCommand, 0);
  await assert.rejects(
    owner.attachSession({ ...target, sessionId: "chat", operationId: "attach" }),
    /ready|conflict/,
  );

  const restarted = createProjectExecutionSetService({
    ...options,
    worktrees: createWorktreeService(worktreeOptions),
  });
  assert.equal((await restarted.prepare(namedInput)).status, "failed");
  assert.equal(calls.length, 2, "ordinary replay cannot authorize setup retry");
  await assert.rejects(restarted.retry({ ...target, operationId: "different" }), /original/);
  await assert.rejects(
    restarted.retry({
      ...target,
      workspaceIdentity: "different-host",
      operationId: input.operationId,
    }),
    /another project source/,
  );
  assert.equal(calls.length, 2);
  const ready = await restarted.retry({ ...target, operationId: input.operationId });
  assert.equal(ready.status, "ready", ready.error);
  assert.deepEqual(calls, [calls[0], calls[1], calls[1]]);
  const after = await restarted.bindings(target);
  assert.deepEqual(
    after.map((view) => view.binding?.id),
    before.map((view) => view.binding?.id),
  );
  assert.deepEqual(
    ready.repositories.map((repo) => repo.baseRef),
    failed.repositories.map((repo) => repo.baseRef),
  );
  assert.ok(after.every((view) => view.binding?.status === "ready" && !view.binding.error));
  assert.deepEqual(
    after.map((view) => view.binding?.branch),
    before.map((view) => view.binding?.branch),
  );
  assert.deepEqual(new Set(after.map((view) => view.binding?.branch)), new Set(["xx", "cc"]));
  assert.equal(
    (await restarted.attachSession({ ...target, sessionId: "chat", operationId: "attach" }))
      .bindings.length,
    2,
  );
});
