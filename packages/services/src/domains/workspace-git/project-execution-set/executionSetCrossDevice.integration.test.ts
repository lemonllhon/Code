import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { buildRemoteWorkspaceIdentity, projectContextForDefinition } from "@lcode/shared";
import { executionSetFixture } from "./adapters/testFixture.js";
import { assertExecutionSetMemberInOrigin } from "./domain/identity.js";
import { createProjectExecutionSetService } from "./node.js";

test("cross-device mixed project rejects external members before inspecting origin filesystem", async (t) => {
  const f = await executionSetFixture(t);
  const [originRepo, secondRepo] = f.repositories;
  const originIdentity = buildRemoteWorkspaceIdentity(originRepo!, {
    kind: "ssh",
    host: "host-a.example.invalid",
    username: "dev",
    port: 22,
  });
  const otherRemoteIdentity = buildRemoteWorkspaceIdentity(originRepo!, {
    kind: "ssh",
    host: "host-b.example.invalid",
    username: "dev",
    port: 22,
  });
  const inspectedPaths: string[] = [];
  const worktrees = Object.create(f.worktrees) as typeof f.worktrees;
  worktrees.inspectOwnedRepository = async (request) => {
    inspectedPaths.push(`${request.workspaceIdentity ?? "local"}:${request.workspacePath}`);
    return f.worktrees.inspectOwnedRepository(request);
  };

  const projectContext = projectContextForDefinition(
    {
      id: "mixed-project",
      name: "Mixed Project",
      revision: 1,
      workspaceIdentity: originIdentity,
      primaryFolderPath: originRepo!,
      sourceFolderPaths: [originRepo!],
      primaryMemberId: "remote-a",
      members: [
        {
          id: "remote-a",
          path: originRepo!,
          label: "Remote A",
          role: "",
          description: "",
          enabled: true,
          source: { kind: "remote", deviceId: "dev-a", workspaceIdentity: originIdentity },
        },
        {
          id: "local-same-path",
          path: originRepo!,
          label: "Local",
          role: "",
          description: "",
          enabled: true,
          source: { kind: "local" },
        },
        {
          id: "remote-b",
          path: secondRepo!,
          label: "Remote B",
          role: "",
          description: "",
          enabled: true,
          source: { kind: "remote", deviceId: "dev-b", workspaceIdentity: otherRemoteIdentity },
        },
      ],
    },
    { workspacePath: originRepo!, workspaceIdentity: originIdentity },
  );

  const owner = createProjectExecutionSetService({
    dataDir: join(f.root, "sets-mixed"),
    worktrees,
  });
  await assert.rejects(
    owner.prepare({
      operationId: "mixed-prepare",
      name: "Mixed",
      projectContext,
    }),
    /cannot span devices|cross-device/i,
  );
  assert.equal(inspectedPaths.length, 0, "mixed cross-device prepare must not inspect origin Host");

  // Defense-in-depth domain guard must reject external members even if a snapshot reaches preparation.
  assert.doesNotThrow(() =>
    assertExecutionSetMemberInOrigin(
      { origin: { workspacePath: originRepo!, workspaceIdentity: originIdentity } },
      projectContext.members[0]!,
    ),
  );
  assert.throws(
    () =>
      assertExecutionSetMemberInOrigin(
        { origin: { workspacePath: originRepo!, workspaceIdentity: originIdentity } },
        projectContext.members[1]!,
      ),
    /cross-device/i,
  );
  assert.throws(
    () =>
      assertExecutionSetMemberInOrigin(
        { origin: { workspacePath: originRepo!, workspaceIdentity: originIdentity } },
        projectContext.members[2]!,
      ),
    /cross-device/i,
  );
});

test("same-host remote multi-folder project prepares execution set with remote identities intact", async (t) => {
  const f = await executionSetFixture(t);
  const [front, back] = f.repositories;
  const target = {
    kind: "ssh" as const,
    host: "host-a.example.invalid",
    username: "dev",
    port: 22,
  };
  const frontIdentity = buildRemoteWorkspaceIdentity(front!, target);
  const backIdentity = buildRemoteWorkspaceIdentity(back!, target);

  const projectContext = projectContextForDefinition(
    {
      id: "remote-suite",
      name: "Remote Suite",
      revision: 1,
      workspaceIdentity: frontIdentity,
      primaryFolderPath: front!,
      sourceFolderPaths: [front!, back!],
      primaryMemberId: "front",
      members: [
        {
          id: "front",
          path: front!,
          label: "Front",
          role: "",
          description: "",
          enabled: true,
          source: { kind: "remote", deviceId: "dev-a", workspaceIdentity: frontIdentity },
        },
        {
          id: "back",
          path: back!,
          label: "Back",
          role: "",
          description: "",
          enabled: true,
          source: { kind: "remote", deviceId: "dev-a", workspaceIdentity: backIdentity },
        },
      ],
    },
    { workspacePath: front!, workspaceIdentity: frontIdentity },
  );

  const owner = createProjectExecutionSetService({
    dataDir: join(f.root, "sets-remote"),
    worktrees: f.worktrees,
  });
  const snapshot = await owner.prepare({
    operationId: "remote-prepare",
    name: "Remote Feature",
    projectContext,
  });
  assert.equal(snapshot.status, "ready", snapshot.error);
  assert.equal(snapshot.repositories.length, 2);
  const attached = await owner.attachSession({
    workspacePath: front!,
    workspaceIdentity: frontIdentity,
    executionSetId: snapshot.id,
    sessionId: "remote-chat",
    operationId: "remote-attach",
  });
  assert.equal(attached.bindings.length, 2);
  assert.ok(
    attached.bindings.every((binding) => binding.workspaceIdentity?.startsWith("remote:ssh:")),
  );
});
