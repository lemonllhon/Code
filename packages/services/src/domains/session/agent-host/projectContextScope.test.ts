import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Emitter, Event } from "@lcode/rpc";
import {
  buildProjectContextSnapshot,
  executionSetRecoveryFaultSchema,
  lcodeProtocolMethods,
  projectContextForDefinition,
  worktreeBindingFaultSchema,
  type LCodeProtocolRequest,
  type LCodeWorkspaceRef,
} from "@lcode/shared";
import { setDataBaseDir } from "#src/foundation/paths.js";
import { createProjectExecutionSetService } from "#src/domains/workspace-git/project-execution-set/node.js";
import { fixture } from "#src/domains/workspace-git/worktree/testFixture.js";
import {
  authorizeProjectContextRequest,
  materializeProjectContext,
} from "./projectContextScope.js";
import { LCodeAgentProcessManager } from "./lcodeAgentProcessManager.js";
import { createLCodeAgentService } from "./lcodeAgentService.js";
import type { LCodeProtocolClient } from "./lcodeProtocolClient.js";

test("project context maps every member to real worktree directories and rejects stale or foreign scopes", async (t) => {
  const { root, repo, service, command } = await fixture(t);
  const frontend = join(repo, "frontend");
  const backend = join(repo, "backend");
  await Promise.all([mkdir(frontend), mkdir(backend)]);
  // Git 不保留空目录，使用真实 tracked 文件验证隔离路径。
  const { writeFile } = await import("node:fs/promises");
  await Promise.all([
    writeFile(join(frontend, "index.txt"), "front"),
    writeFile(join(backend, "index.txt"), "back"),
  ]);
  await command(repo, "add", ".");
  await command(repo, "commit", "-m", "members");
  const binding = await service.prepare({
    workspacePath: repo,
    taskId: "chat",
    requestId: "prepare",
    sourceFolderPaths: [frontend, backend],
    setupCommands: [],
  });
  const workspace: LCodeWorkspaceRef = {
    workspacePath: binding.workspacePath,
    workspaceKey: binding.workspacePath,
    executionBindingId: binding.id,
    originWorkspacePath: repo,
  };
  const settings = {
    localProjects: [
      {
        id: "project",
        name: "Shop",
        primaryFolderPath: repo,
        sourceFolderPaths: [repo, frontend, backend],
      },
    ],
  };
  const snapshot = buildProjectContextSnapshot(settings, workspace)!;
  await authorizeProjectContextRequest(workspace, "chat", { workspacePath: repo }, service);
  const actual = await materializeProjectContext(snapshot, workspace, "chat", service);
  assert.deepEqual(
    actual?.members.map((member) => member.workspacePath),
    [
      binding.checkoutPath,
      join(binding.checkoutPath, "frontend"),
      join(binding.checkoutPath, "backend"),
    ],
  );
  await assert.rejects(
    authorizeProjectContextRequest(
      { ...workspace, originWorkspacePath: root },
      "chat",
      { workspacePath: repo },
      service,
    ),
    /scope-mismatch/,
  );
  await assert.rejects(
    materializeProjectContext(
      snapshot,
      { ...workspace, executionBindingId: "other" },
      "chat",
      service,
    ),
    /no longer ready/,
  );
  await assert.rejects(
    materializeProjectContext(
      { ...snapshot, origin: { workspacePath: repo, workspaceIdentity: "another-host" } },
      workspace,
      "chat",
      service,
    ),
    /another source/,
  );
  await command(binding.checkoutPath, "switch", "-c", "topic");
  const changed = (error: unknown) => {
    assert.ok(error instanceof Error && "data" in error);
    assert.equal(
      worktreeBindingFaultSchema.parse(error.data).reasonCode,
      "guard.worktreeBinding.branch-changed",
    );
    assert.ok(error.message.includes(binding.branch));
    return true;
  };
  await assert.rejects(
    authorizeProjectContextRequest(workspace, "chat", { workspacePath: repo }, service),
    changed,
  );
  await assert.rejects(materializeProjectContext(snapshot, workspace, "chat", service), changed);
  await assert.rejects(
    materializeProjectContext(
      snapshot,
      { ...workspace, workspaceIdentity: "foreign" },
      "chat",
      service,
    ),
    (error: unknown) =>
      error instanceof Error && !("data" in error) && !error.message.includes(binding.branch),
  );
  await command(binding.checkoutPath, "switch", binding.branch);
  await authorizeProjectContextRequest(workspace, "chat", { workspacePath: repo }, service);
  assert.equal(
    (await materializeProjectContext(snapshot, workspace, "chat", service))?.executionBindingId,
    binding.id,
  );
});

test("reverse project admission distinguishes a missing set membership from a changed task branch", async (t) => {
  const { root, repo, service: worktrees, command } = await fixture(t);
  const origin = { workspacePath: repo };
  const setOwner = createProjectExecutionSetService({ dataDir: join(root, "sets"), worktrees });
  const set = await setOwner.prepare({
    operationId: "prepare",
    name: "Project",
    projectContext: projectContextForDefinition(
      {
        id: "fixture-project",
        name: "Project",
        primaryFolderPath: repo,
        sourceFolderPaths: [repo],
      },
      origin,
    ),
  });
  assert.equal(set.status, "ready", set.error);
  const target = { ...origin, executionSetId: set.id };
  const ref = await setOwner.attachSession({
    ...target,
    sessionId: "owner",
    operationId: "attach",
  });
  const source = ref.bindings[0]!.workspacePath;
  const workspace = { workspacePath: source, workspaceKey: source, executionSetRef: ref };
  const before = await setOwner.get(target);
  const requests = new Emitter<LCodeProtocolRequest>();
  const missing = Promise.withResolvers<{ message: string; data?: unknown }>();
  const foreign = Promise.withResolvers<{ message: string; data?: unknown }>();
  const changed = Promise.withResolvers<{ message: string; data?: unknown }>();
  let preferencesReads = 0;
  setDataBaseDir(root);
  const client = {
    isDisposed: false,
    onNotification: Event.None,
    onRequest: requests.event,
    onClose: Event.None,
    request: async (_method: string, params: { workspace: unknown }) => ({
      workspace: params.workspace,
      mode: "build",
      slashCommands: [],
    }),
    respondError: async (id: number, error: { message: string; data?: unknown }) =>
      (id === 1 ? missing : id === 2 ? foreign : changed).resolve(error),
  } as unknown as LCodeProtocolClient;
  t.mock.method(LCodeAgentProcessManager.prototype, "getClient", async () => client);
  const agent = createLCodeAgentService({
    worktreeService: worktrees,
    projectExecutionSetService: setOwner,
    resolveSessionRuntimePreferences: async () => {
      preferencesReads++;
      throw new Error("Scope refusal must precede preference resolution");
    },
  });
  t.after(async () => {
    await agent.disposeAllAndWait();
    requests.dispose();
    setDataBaseDir(null);
  });
  await agent.readWorkspacePresentation(origin);
  const send = (id: number, targetWorkspace: LCodeWorkspaceRef) =>
    requests.fire({
      id,
      method: lcodeProtocolMethods.sessionRequestRuntimePreferences,
      params: {
        sessionId: "unattached",
        scope: "project-admission",
        projectContext: { version: 1, workspace: targetWorkspace },
      },
    });
  send(1, workspace);
  send(2, {
    ...workspace,
    executionSetRef: { ...ref, origin: { ...origin, workspaceIdentity: "foreign" } },
  });
  const denied = await foreign.promise;
  assert.match(denied.message, /scope-mismatch/);
  assert.equal(denied.data, undefined);
  const blocked = await missing.promise;
  assert.deepEqual(executionSetRecoveryFaultSchema.parse(blocked.data), {
    reasonCode: "guard.worktreeRecoveryRequired",
    message: blocked.message,
    missingSessionAttachment: true,
  });
  assert.match(blocked.message, /not attached/);
  const task = await worktrees.prepare({
    ...origin,
    taskId: "unattached",
    requestId: "prepare-task",
    setupCommands: [],
  });
  await command(task.checkoutPath, "switch", "-c", "topic");
  send(3, {
    workspacePath: task.workspacePath,
    workspaceKey: task.workspacePath,
    executionBindingId: task.id,
    originWorkspacePath: repo,
  });
  const drifted = await changed.promise;
  assert.deepEqual(worktreeBindingFaultSchema.parse(drifted.data), {
    reasonCode: "guard.worktreeBinding.branch-changed",
    message: drifted.message,
  });
  assert.equal(preferencesReads, 0);
  assert.deepEqual(await setOwner.get(target), before);
});

test("project context maps members under symlinked ancestor directories and still rejects escaping symlinks", async (t) => {
  const { command, options } = await fixture(t);
  const sandbox = await mkdtemp(join(tmpdir(), "lcode-project-context-symlink-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const realParent = join(sandbox, "real-parent");
  const parentLink = join(sandbox, "parent-link");
  const outside = join(sandbox, "outside");
  await Promise.all([mkdir(realParent, { recursive: true }), mkdir(outside, { recursive: true })]);
  const linkType = process.platform === "win32" ? "junction" : "dir";
  await symlink(realParent, parentLink, linkType);

  await command(realParent, "init", "--initial-branch=main", "repo");
  const realRepo = join(realParent, "repo");
  await command(realRepo, "config", "user.name", "Symlink Admission");
  await command(realRepo, "config", "user.email", "admission@example.invalid");
  const realFrontend = join(realRepo, "frontend");
  await mkdir(realFrontend, { recursive: true });
  await writeFile(join(realFrontend, "index.txt"), "front\n");
  await command(realRepo, "add", ".");
  await command(realRepo, "commit", "-m", "init");

  const escaping = join(realRepo, "escaped");
  await symlink(outside, escaping, linkType);

  const aliasRepo = join(parentLink, "repo");
  const aliasFrontend = join(aliasRepo, "frontend");
  const { createWorktreeService } = await import("#src/domains/workspace-git/worktree/node.js");
  const service = createWorktreeService({ dataDir: join(sandbox, "data"), git: options.git });
  const binding = await service.prepare({
    workspacePath: aliasRepo,
    taskId: "symlink-chat",
    requestId: "symlink-prepare",
    sourceFolderPaths: [aliasRepo, aliasFrontend],
    setupCommands: [],
  });
  const workspace: LCodeWorkspaceRef = {
    workspacePath: binding.workspacePath,
    workspaceKey: binding.workspacePath,
    executionBindingId: binding.id,
    originWorkspacePath: aliasRepo,
  };
  const settings = {
    localProjects: [
      {
        id: "symlink-project",
        name: "SymlinkRepo",
        primaryFolderPath: aliasRepo,
        sourceFolderPaths: [aliasRepo, aliasFrontend],
      },
    ],
  };
  const snapshot = buildProjectContextSnapshot(settings, workspace)!;
  await authorizeProjectContextRequest(
    workspace,
    "symlink-chat",
    { workspacePath: aliasRepo },
    service,
  );
  const actual = await materializeProjectContext(snapshot, workspace, "symlink-chat", service);
  assert.deepEqual(
    actual?.members.map((member) => member.workspacePath),
    [binding.checkoutPath, join(binding.checkoutPath, "frontend")],
  );

  // In-repo symlink pointing outside the repository must still be rejected during admission.
  const escapingSnapshot = buildProjectContextSnapshot(
    {
      localProjects: [
        {
          id: "escaping-project",
          name: "EscapingRepo",
          primaryFolderPath: aliasRepo,
          sourceFolderPaths: [aliasRepo, join(aliasRepo, "escaped")],
        },
      ],
    },
    workspace,
  )!;
  await assert.rejects(
    materializeProjectContext(escapingSnapshot, workspace, "symlink-chat", service),
    /outside this worktree repository/i,
  );
});
