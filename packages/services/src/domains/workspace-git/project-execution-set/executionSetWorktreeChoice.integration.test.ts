import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { ProjectMemberWorktreeChoice } from "@lcode/shared";
import type { WorktreeBinding } from "#src/domains/workspace-git/worktree/contract.js";
import { setupProjectSync } from "./adapters/projectSyncFixture.js";
import { createProjectExecutionSetService } from "./node.js";

test("V1 sets reject managed member bindings at selection and admission while keeping history", async (t) => {
  const f = await setupProjectSync(t);
  const source = await f.addRepository();
  const borrowed = await f.worktrees.createWorkspace({
    workspacePath: source,
    requestId: "borrow",
    branchName: "borrow",
  });
  const definition = f.context([...f.repositories, source], 2);
  definition.members[2]!.worktreeChoices = {
    [f.set.id]: { kind: "reuse", bindingId: borrowed.id, sourcePath: source },
  };
  let environment: Pick<WorktreeBinding, "environmentPolicy" | "environmentRef"> = {
    environmentPolicy: "managed",
  };
  const owner = createProjectExecutionSetService({
    ...f.options,
    worktrees: {
      ...f.worktrees,
      getBinding: async (params) => {
        const binding = await f.worktrees.getBinding(params);
        return binding?.id === borrowed.id ? { ...binding, ...environment } : binding;
      },
    },
  });
  await assert.rejects(
    owner.synchronizeProject({ ...f.target, projectContext: definition }),
    /local environment/,
  );
  const update = (await owner.get(f.scope))?.projectUpdate;
  assert.equal(update?.preflightFailure?.memberId, definition.members[2]!.memberId);
  assert.equal((await f.owner.resolveContext(f.target)).context.members.length, 2);

  // 使用旧端可发布的同一映射，验证重开会话和为已冻结的输入请求许可都重新核实环境。
  await f.owner.synchronizeProject({ ...f.target, projectContext: definition });
  environment = {
    environmentPolicy: undefined,
    environmentRef: { environmentId: "e".repeat(32), revision: 1 },
  };
  const history = await owner.resolveContext({ ...f.target, metadataOnly: true });
  assert.equal(history.context.members[2]?.bindingId, borrowed.id);
  await assert.rejects(owner.resolveContext(f.target), /local environment/);
  await assert.rejects(
    owner.acquireExecution({ ...f.target, projectContext: history.context, ownerId: "frozen" }),
    /local environment/,
  );
  await owner.synchronizeProject({ ...f.target, projectContext: f.context(f.repositories, 3) });
  assert.equal((await owner.resolveContext(f.target)).context.members.length, 2);
});

test("sets choose exact independent bindings and leave borrowed edits and owners intact", async (t) => {
  const f = await setupProjectSync(t);
  const source = await f.addRepository();
  const worktree = (branchName: string) =>
    f.worktrees.createWorkspace({ workspacePath: source, requestId: branchName, branchName });
  const payments = await worktree("payments");
  const reporting = await worktree("reporting");
  await writeFile(join(payments.checkoutPath, "unsaved.txt"), "keep checkout edits");
  const deletedSessions: string[] = [];
  const owner = createProjectExecutionSetService({
    ...f.options,
    deleteSessions: async ({ sessions }) => {
      deletedSessions.push(...sessions.map(({ sessionId }) => sessionId));
    },
  });
  const other = await owner.prepare({
    operationId: "other",
    name: "Reporting",
    projectContext: f.context(),
  });
  const otherTarget = { ...f.target, executionSetId: other.id, sessionId: "other-chat" };
  await owner.attachSession({ ...otherTarget, operationId: "other-chat" });
  const definition = f.context([...f.repositories, source], 2);
  const choice = (bindingId: string): ProjectMemberWorktreeChoice => ({
    kind: "reuse",
    bindingId,
    sourcePath: source,
  });
  const third = definition.members[2]!;
  const invalid = structuredClone(definition);
  const foreignRoot = f.repositories[1]!;
  const foreign = await f.worktrees.createWorkspace({
    workspacePath: foreignRoot,
    requestId: "foreign",
    branchName: "foreign",
  });
  invalid.members[2]!.worktreeChoices = {
    [f.set.id]: { kind: "reuse", bindingId: foreign.id, sourcePath: foreignRoot },
  };
  await assert.rejects(
    owner.synchronizeProject({ ...f.target, projectContext: invalid }),
    /different repository|scope mismatch/,
  );
  assert.equal((await owner.resolveContext(f.target)).context.members.length, 2);
  definition.revision++;
  third.worktreeChoices = { [f.set.id]: choice(payments.id), [other.id]: choice(reporting.id) };
  await owner.synchronizeProject({ ...f.target, projectContext: definition });
  await owner.synchronizeProject({ ...otherTarget, projectContext: definition });
  const first = await owner.resolveContext(f.target);
  const second = await owner.resolveContext(otherTarget);
  assert.equal(first.context.members[2]?.workspacePath, payments.checkoutPath);
  assert.equal(second.context.members[2]?.bindingId, reporting.id);
  assert.equal(
    await readFile(join(first.context.members[2]!.workspacePath, "unsaved.txt"), "utf8"),
    "keep checkout edits",
  );
  assert.equal((await f.worktrees.list({ workspacePath: source })).length, 2);

  const archived = await owner.archive({ ...f.scope, operationId: "archive" });
  assert.equal(archived.status, "archived", archived.error);
  await owner.delete!({ ...f.scope, operationId: "delete", expectedRevision: archived.revision });
  assert.deepEqual(deletedSessions.sort(), ["old", "sibling"]);
  assert.equal(
    (await f.worktrees.getBinding({ workspacePath: source, bindingId: payments.id }))?.status,
    "ready",
  );
  assert.equal(
    await readFile(join(payments.checkoutPath, "unsaved.txt"), "utf8"),
    "keep checkout edits",
  );
  assert.equal(
    (await owner.resolveContext(otherTarget)).context.members[2]?.bindingId,
    reporting.id,
  );
  assert.equal(await f.command(source, "branch", "--show-current"), "main");
});

test("a linked source uses its own HEAD and an explicit base may select a different branch", async (t) => {
  const f = await setupProjectSync(t);
  const source = await f.addRepository();
  await f.owner.synchronizeProject({
    ...f.target,
    projectContext: f.context([...f.repositories, source], 2),
  });
  await f.owner.synchronizeProject({ ...f.target, projectContext: f.context(f.repositories, 3) });
  const linked = join(f.root, "linked-edge");
  await f.command(source, "worktree", "add", "-b", "different", linked);
  await f.command(linked, "commit", "--allow-empty", "-m", "different content");
  const linkedDefinition = f.context([...f.repositories, linked], 4);
  linkedDefinition.members[2]!.memberId = "linked-edge";
  const linkedResult = await f.owner.synchronizeProject({
    ...f.target,
    projectContext: linkedDefinition,
  });
  assert.equal(
    linkedResult.repositories.find((plan) => plan.repositoryRoot === linked)?.baseRef,
    await f.command(linked, "rev-parse", "HEAD"),
  );
  const explicit = structuredClone(linkedDefinition);
  explicit.revision++;
  explicit.members[2]!.worktreeChoices = {
    [f.set.id]: { kind: "create", baseRef: "main", branchName: "review/third" },
  };
  const prior = await f.owner.resolveContext(f.target);
  const updated = await f.owner.synchronizeProject({ ...f.target, projectContext: explicit });
  const chosen = updated.repositories.find(({ branchName }) => branchName === "review/third");
  assert.equal(chosen?.baseRef, await f.command(source, "rev-parse", "main"));
  assert.notEqual(chosen?.bindingId, prior.context.members[2]?.bindingId);
  const leases = await f.owner.acquireExecution({
    ...f.target,
    projectContext: prior.context,
    ownerId: "frozen-turn",
  });
  for (const lease of leases)
    await f.worktrees.releaseCheckout({ token: lease.token, ownerId: lease.ownerId });
  assert.equal(await f.command(linked, "branch", "--show-current"), "different");
});
