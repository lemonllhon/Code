import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import test from "node:test";
import { buildRemoteWorkspaceIdentity } from "../packages/shared/src/remote-workspace-identity.js";
import {
  projectContextForDefinition,
  buildProjectContextSnapshot,
} from "../packages/shared/src/projectContext.js";
import {
  authorizeProjectContextRequest,
  materializeProjectContext,
} from "../packages/services/src/lcode-agent/projectContextScope.js";
import { executionSetFixture } from "../packages/services/src/project-execution-set/adapters/testFixture.js";
import { createProjectExecutionSetService } from "../packages/services/src/project-execution-set/node.js";
import { handleWorktreeRequest } from "../packages/services/src/lcode-agent/worktreeRequests.js";
import {
  prepareProtocolExecutionSet,
  restoreProtocolExecutionSet,
} from "../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/protocol-execution-set.js";
import type { LCodeProtocolAgentServerContext } from "../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/server-types.js";
import { executionIntentSchema } from "../packages/shared/src/worktreeExecution.js";
import { requestProjectContextForWorkspace } from "../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/admission-project-context.js";
import { PROTOCOL_PREPARATION_REQUEST_TIMEOUT_MS } from "../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/protocol-request-deadlines.js";

test("CLI preparation and cold restore reuse the target Host's complete remote execution set", async (t) => {
  const f = await executionSetFixture(t);
  const workspaceIdentity = buildRemoteWorkspaceIdentity(f.repositories[0]!, {
    kind: "ssh",
    host: "fixture.invalid",
    username: "fixture",
    port: 22,
  });
  const origin = { workspacePath: f.repositories[0]!, workspaceIdentity };
  const workspace = { ...origin, workspaceKey: workspaceIdentity, remoteSessionId: "attachment" };
  const projectContext = projectContextForDefinition(
    {
      id: "shop",
      name: "Shop",
      primaryFolderPath: origin.workspacePath,
      sourceFolderPaths: f.repositories,
      workspaceIdentity,
    },
    origin,
  );
  const owner = createProjectExecutionSetService({
    dataDir: join(f.root, "sets"),
    worktrees: f.worktrees,
  });
  const bases = ["frontend-base", "backend-base"];
  const commits = await Promise.all(
    f.repositories.map(async (repository, index) => {
      await f.command(repository, "branch", bases[index]!);
      const baseline = await f.command(repository, "rev-parse", "HEAD");
      await writeFile(join(repository, "later.txt"), "later main commit");
      await f.command(repository, "add", ".");
      await f.command(repository, "commit", "-m", "later main");
      return baseline;
    }),
  );
  const calls: string[] = [];
  let latestContext = projectContext;
  const context = {
    requestClient: async (
      method: string,
      params: unknown,
      schema: { parse(value: unknown): unknown },
      options?: { timeoutMs?: number },
    ) => {
      calls.push(method);
      if (method === "session/requestRuntimePreferences") {
        const request = params as {
          sessionId: string;
          projectContext: { workspace: typeof workspace & { executionSetRef?: unknown } };
        };
        const scope = request.projectContext.workspace;
        if (scope.executionSetRef) {
          assert.equal(options?.timeoutMs, PROTOCOL_PREPARATION_REQUEST_TIMEOUT_MS);
          await authorizeProjectContextRequest(
            scope as never,
            request.sessionId,
            origin,
            f.worktrees,
            owner,
          );
          return {
            projectContext: await materializeProjectContext(
              latestContext,
              scope as never,
              request.sessionId,
              f.worktrees,
              owner,
            ),
          };
        }
        return { projectContext: latestContext };
      }
      return schema.parse(await handleWorktreeRequest(method, params, origin, f.worktrees, owner));
    },
  } as unknown as LCodeProtocolAgentServerContext;
  const prepared = await prepareProtocolExecutionSet(context, {
    workspace,
    taskId: "chat",
    requestId: "create",
    execution: executionIntentSchema.parse({
      mode: "worktree",
      collaboration: true,
      taskName: "Feature",
      baseRefs: Object.fromEntries(
        projectContext.members.map((member, index) => [member.memberId, bases[index]]),
      ),
      branchNames: Object.fromEntries(
        projectContext.members.map((member, index) => [member.memberId, index ? "cc" : "xx"]),
      ),
    }),
  });
  assert.equal(prepared.workspace.executionSetRef?.bindings.length, 2);
  assert.equal(
    prepared.workspace.executionBindingId,
    undefined,
    "a set is not a synthetic single binding",
  );
  assert.equal(prepared.workspace.remoteSessionId, "attachment");
  for (const binding of prepared.workspace.executionSetRef!.bindings)
    assert.ok(binding.workspaceIdentity?.includes("fixture.invalid"));
  const saved = (await owner.list(origin))[0]!;
  for (const repository of saved.repositories) {
    const index = f.repositories.indexOf(repository.repositoryRoot);
    assert.equal(repository.baseRef, commits[index]);
    assert.equal(repository.branchName, index ? "cc" : "xx");
    const binding = (await owner.bindings({ ...origin, executionSetId: saved.id })).find(
      (view) => view.repositoryId === repository.id,
    )!.binding!;
    assert.equal(
      await f.command(binding.checkoutPath, "symbolic-ref", "--short", "HEAD"),
      index ? "cc" : "xx",
    );
    assert.notEqual(
      await f.command(repository.repositoryRoot, "rev-parse", "HEAD"),
      commits[index],
    );
  }
  const restored = await restoreProtocolExecutionSet(
    context,
    prepared.workspace,
    "chat",
    prepared.workspace,
  );
  assert.deepEqual(restored.workspace.executionSetRef, prepared.workspace.executionSetRef);
  const child = await prepareProtocolExecutionSet(context, {
    workspace,
    taskId: "child",
    requestId: "child",
    execution: {
      mode: "worktree",
      executionSetId: prepared.workspace.executionSetRef!.executionSetId,
    },
  });
  assert.deepEqual(child.workspace.executionSetRef, prepared.workspace.executionSetRef);
  assert.equal((await owner.list(origin)).length, 1);
  await assert.rejects(
    restoreProtocolExecutionSet(context, prepared.workspace, "chat", {
      ...prepared.workspace,
      workspacePath: f.repositories[0]!,
    }),
    /paths or bindings differ/,
  );
  await assert.rejects(
    handleWorktreeRequest(
      "executionSet/resolveExecution",
      {
        ...origin,
        workspaceIdentity: "another-target",
        sessionId: "chat",
        executionSetId: prepared.workspace.executionSetRef!.executionSetId,
      },
      origin,
      f.worktrees,
      owner,
    ),
    /scope/,
  );
  assert.ok(calls.includes("executionSet/prepareExecution"));
  // 保存项目新增成员后，旧会话下一次 admission 自动扩展；旧引用仍须逐 binding 验证。
  const edge = join(f.root, "edge");
  await f.command(f.root, "init", "--initial-branch=main", "edge");
  await f.command(edge, "config", "user.name", "Fixture");
  await f.command(edge, "config", "user.email", "fixture@example.invalid");
  await writeFile(join(edge, "edge.txt"), "edge");
  await f.command(edge, "add", ".");
  await f.command(edge, "commit", "-m", "edge");
  const latest = buildProjectContextSnapshot(
    {
      localProjects: [
        {
          id: "shop",
          name: "Shop",
          revision: 2,
          primaryFolderPath: origin.workspacePath,
          workspaceIdentity,
          sourceFolderPaths: [...f.repositories, edge],
        },
      ],
    },
    prepared.workspace,
  )!;
  assert.equal(latest.members.length, 3);
  await authorizeProjectContextRequest(prepared.workspace, "chat", origin, f.worktrees, owner);
  latestContext = latest;
  const freshBeforeSync = await prepareProtocolExecutionSet(context, {
    workspace,
    taskId: "new-before-sync",
    requestId: "new-before-sync",
    execution: { mode: "worktree", executionSetId: saved.id },
  });
  assert.equal(freshBeforeSync.workspace.executionSetRef?.bindings.length, 2);
  const firstInput = await requestProjectContextForWorkspace(
    context,
    freshBeforeSync.workspace,
    "new-before-sync",
  );
  assert.equal(
    firstInput?.members.length,
    3,
    "a new chat's first input synchronizes the old set automatically",
  );
  const admitted = await requestProjectContextForWorkspace(context, prepared.workspace, "chat");
  assert.equal(admitted?.members.length, 3);
  assert.equal(admitted?.revision, 2);
  assert.equal(
    (await materializeProjectContext(null, prepared.workspace, "chat", f.worktrees, owner))?.members
      .length,
    3,
    "removing the project definition retains historical execution scope",
  );
  assert.equal(
    admitted?.members
      .find((m) => m.sourcePath === edge)
      ?.workspaceIdentity?.includes("fixture.invalid"),
    true,
  );
  await authorizeProjectContextRequest(child.workspace, "child", origin, f.worktrees, owner);
  const newChild = await prepareProtocolExecutionSet(context, {
    workspace,
    taskId: "new-child",
    requestId: "new-child",
    execution: { mode: "worktree", executionSetId: saved.id },
  });
  assert.equal(newChild.workspace.executionSetRef?.bindings.length, 3);
  const cold = await restoreProtocolExecutionSet(
    context,
    prepared.workspace,
    "chat",
    prepared.workspace,
  );
  assert.equal(cold.workspace.executionSetRef?.bindings.length, 3);
  const permits = (await handleWorktreeRequest(
    "checkout/acquireWriter",
    {
      workspacePath: prepared.workspace.workspacePath,
      workspaceIdentity: prepared.workspace.workspaceIdentity,
      sessionId: "chat",
      requestId: "run",
      executionSetRef: prepared.workspace.executionSetRef,
    },
    origin,
    f.worktrees,
    owner,
  )) as { permitId: string; additionalPermitIds: string[] };
  assert.equal(
    permits.additionalPermitIds.length,
    2,
    "old reference still acquires all current checkout permits",
  );
  await handleWorktreeRequest(
    "checkout/releaseWriter",
    { ...permits, sessionId: "chat" },
    origin,
    f.worktrees,
    owner,
  );
  const forged = structuredClone(prepared.workspace);
  forged.executionSetRef!.bindings[0]!.bindingId = "f".repeat(32);
  await assert.rejects(
    authorizeProjectContextRequest(forged, "chat", origin, f.worktrees, owner),
    /scope-mismatch/,
  );
  await assert.rejects(
    handleWorktreeRequest(
      "checkout/acquireWriter",
      {
        workspacePath: forged.workspacePath,
        workspaceIdentity: forged.workspaceIdentity,
        sessionId: "chat",
        requestId: "bad",
        executionSetRef: forged.executionSetRef,
      },
      origin,
      f.worktrees,
      owner,
    ),
    /reference/,
  );
});
