import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { createSettingService } from "./settingService.js";
import { applyProjectMutation } from "./projectMutations.js";
import {
  appSettingsSchema,
  projectDefinitionKey,
  findProjectDefinition,
  projectCombinationId,
  buildProjectContextSnapshot,
  buildRemoteWorkspaceIdentity,
  projectMemberKey,
} from "@lcode/shared";

test("remote removal commits definition and origin history together without touching same-path local or other devices", async () => {
  const targets = ["a", "b"].map((host) => ({
    kind: "ssh" as const,
    host: `${host}.example.test`,
    username: "dev",
  }));
  const identities = targets.map((target) => buildRemoteWorkspaceIdentity("/same", target));
  const local = {
    id: "local",
    name: "Local",
    primaryFolderPath: "/same",
    sourceFolderPaths: ["/same"],
  };
  const remote = {
    ...local,
    id: "a",
    name: "Remote",
    workspaceIdentity: identities[0],
    revision: 1,
  };
  const mixed = {
    ...remote,
    members: [
      { id: "remote-anchor", path: "/same" },
      { id: "local-member", path: "/same", source: { kind: "local" } },
    ],
  };
  const settings = appSettingsSchema.parse({
    localProjects: [local],
    projectDefinitions: {
      version: 1,
      projects: [local, mixed, { ...remote, id: "b", workspaceIdentity: identities[1] }],
    },
    recentProjects: ["/same"],
    lastWorkspaceSession: [
      { kind: "local", workspacePath: "/same", localProjectId: "local" },
      { kind: "local", workspacePath: "/same", localProjectId: "a" },
      ...targets.map((target) => ({
        kind: "remote",
        workspacePath: "/same",
        target,
        lastOpenedAt: 1,
        lastConnectionStatus: "failed",
      })),
      {
        kind: "remote",
        workspacePath: "/same",
        target: targets[0],
        localProjectId: "retired-entry",
        lastOpenedAt: 1,
        lastConnectionStatus: "failed",
      },
    ],
    lastActiveTabIndex: 4,
    projectExecutionPreferences: {
      "/same": { executionMode: "local" },
      [identities[0]!]: { executionMode: "worktree" },
      [identities[1]!]: { executionMode: "local" },
    },
  });
  const request = {
    type: "remove" as const,
    operationId: "remove-remote",
    projectId: "a",
    expectedRevision: 1,
    workspace: { workspacePath: "/same", workspaceIdentity: identities[0] },
  };
  const wrongScope = await applyProjectMutation(settings, {
    ...request,
    workspace: { workspacePath: "/same", workspaceIdentity: identities[1] },
  });
  assert.equal(wrongScope.result.status, "conflict");
  assert.equal(wrongScope.next, undefined);
  const { next, result } = await applyProjectMutation(settings, request);
  assert.equal(result.status, "applied");
  assert.deepEqual(
    next!.projectDefinitions!.projects.map((project) => project.id),
    ["local", "b"],
  );
  assert.deepEqual(
    next!.lastWorkspaceSession!.map((entry) =>
      entry.kind === "local" ? "local" : entry.target.kind === "ssh" ? entry.target.host : "other",
    ),
    ["local", "b.example.test"],
  );
  assert.deepEqual(next!.recentProjects, ["/same"]);
  assert.deepEqual(next!.projectExecutionPreferences, {
    "/same": { executionMode: "local" },
    [identities[1]!]: { executionMode: "local" },
  });
  assert.equal(next!.lastActiveTabIndex, 1);
  assert.equal(settings.lastWorkspaceSession.length, 5);
  assert.deepEqual(await applyProjectMutation(next!, request), { result });
});

test("local-primary mixed removal drops only explicitly linked restore records and preserves local folder settings", async () => {
  const target = { kind: "ssh" as const, host: "a.example.test", username: "dev" };
  const workspaceIdentity = buildRemoteWorkspaceIdentity("/same", target);
  const mixed = {
    id: "mixed",
    name: "Mixed",
    primaryFolderPath: "/same",
    sourceFolderPaths: ["/same", "/more-local"],
    revision: 1,
    members: [
      { id: "local-main", path: "/same" },
      { id: "local-member", path: "/more-local", source: { kind: "local" } },
      {
        id: "remote-member",
        path: "/same",
        source: { kind: "remote", deviceId: "a", workspaceIdentity },
      },
    ],
  };
  const standaloneRemote = {
    kind: "remote" as const,
    workspacePath: "/same",
    target,
    lastOpenedAt: 1,
    lastConnectionStatus: "failed",
  };
  const settings = appSettingsSchema.parse({
    projectDefinitions: { version: 1, projects: [mixed] },
    recentProjects: ["/same", "/more-local"],
    lastWorkspaceSession: [
      { kind: "local", workspacePath: "/same", localProjectId: "mixed" },
      { kind: "local", workspacePath: "/same" },
      { kind: "local", workspacePath: "/more-local" },
      { ...standaloneRemote, localProjectId: "mixed" },
      standaloneRemote,
    ],
    projectExecutionPreferences: {
      "/same": { executionMode: "worktree" },
      "/more-local": { executionMode: "local" },
      [workspaceIdentity]: { executionMode: "local" },
    },
    lastActiveTabIndex: 4,
  });
  const request = {
    type: "remove" as const,
    projectId: "mixed",
    operationId: "remove-local-anchored-mixed",
    expectedRevision: 1,
    workspace: { workspacePath: "/same" },
  };
  const { next, result } = await applyProjectMutation(settings, request);
  assert.equal(result.status, "applied");
  assert.deepEqual(next!.projectDefinitions!.projects, []);
  assert.deepEqual(next!.recentProjects, settings.recentProjects);
  assert.deepEqual(next!.projectExecutionPreferences, settings.projectExecutionPreferences);
  assert.deepEqual(
    next!.lastWorkspaceSession,
    [1, 2, 4].map((index) => settings.lastWorkspaceSession[index]),
  );
  assert.equal(next!.lastActiveTabIndex, 2);
  assert.deepEqual(await applyProjectMutation(next!, request), { result });
});

test("another settings owner cannot restore a removed project from a stale workspace snapshot", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-project-removal-history-"));
  const previous = process.env.LCODE_DESKTOP_HOME_DIR;
  process.env.LCODE_DESKTOP_HOME_DIR = directory;
  try {
    const first = createSettingService();
    const second = createSettingService();
    const workspacePath = "/same";
    const target = { kind: "ssh" as const, host: "a.example.test", username: "dev" };
    const workspaceIdentity = buildRemoteWorkspaceIdentity(workspacePath, target);
    const saved = await first.mutateProject({
      type: "save",
      operationId: "save-remote",
      projectId: "remote",
      expectedRevision: null,
      project: {
        id: "remote",
        name: "Remote project",
        primaryFolderPath: workspacePath,
        sourceFolderPaths: [workspacePath],
        workspaceIdentity,
      },
    });
    assert.equal(saved.status, "applied");
    const otherLocal = { kind: "local" as const, workspacePath };
    const remote = {
      kind: "remote" as const,
      workspacePath,
      target,
      lastOpenedAt: 1,
      lastConnectionStatus: "failed" as const,
    };
    const otherRemote = { ...remote, target: { ...target, host: "b.example.test" } };
    await second.update({
      lastWorkspaceSession: [
        otherLocal,
        { ...otherLocal, localProjectId: "remote" },
        remote,
        { ...remote, localProjectId: "remote" },
        otherRemote,
      ],
    });
    const stale = (await second.get()).lastWorkspaceSession!;
    assert.equal(
      (
        await first.mutateProject({
          type: "remove",
          operationId: "remove-remote",
          projectId: "remote",
          expectedRevision: 1,
          workspace: { workspacePath, workspaceIdentity },
        })
      ).status,
      "applied",
    );
    const removed = await first.get();
    await second.update({ lastWorkspaceSession: stale, lastActiveTabIndex: stale.length - 1 });
    const afterStale = await first.get();
    assert.deepEqual(afterStale.lastWorkspaceSession, removed.lastWorkspaceSession);
    assert.equal(afterStale.lastActiveTabIndex, 1);

    const fresh = {
      ...remote,
      lastOpenedAt: Date.now() + 1,
      lastConnectionStatus: "connected" as const,
    };
    await first.update({ lastWorkspaceSession: [otherLocal, fresh, otherRemote] });
    const reopened = await second.get();
    assert.ok(
      reopened.lastWorkspaceSession!.some(
        (entry) => "lastOpenedAt" in entry && entry.lastOpenedAt === fresh.lastOpenedAt,
      ),
    );
    await second.update({ lastWorkspaceSession: stale });
    assert.deepEqual((await first.get()).lastWorkspaceSession, reopened.lastWorkspaceSession);
  } finally {
    if (previous === undefined) delete process.env.LCODE_DESKTOP_HOME_DIR;
    else process.env.LCODE_DESKTOP_HOME_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  }
});

test("mixed device save keeps composite IDs and revisions, stats only local additions, and rejects forged device identity", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-mixed-save-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const devices = ["A", "B"].map((id) => ({
    id,
    name: id,
    revision: 1,
    target: { kind: "ssh" as const, host: `${id.toLowerCase()}.example.test`, username: "dev" },
  }));
  const members = [
    {
      id: "local",
      path: root,
      role: "",
      label: "",
      description: "local",
      enabled: true,
      source: { kind: "local" as const },
    },
    ...devices.map((device) => ({
      id: device.id,
      path: "/same-missing-remote-path",
      role: "",
      label: "",
      description: device.id,
      enabled: true,
      source: {
        kind: "remote" as const,
        deviceId: device.id,
        workspaceIdentity: buildRemoteWorkspaceIdentity("/same-missing-remote-path", device.target),
      },
    })),
  ];
  const settings = appSettingsSchema.parse({ remoteDevices: { version: 1, devices } });
  const request = {
    type: "save" as const,
    operationId: "create-mixed",
    projectId: "mixed",
    expectedRevision: null,
    project: {
      id: "mixed",
      name: "Mixed",
      primaryFolderPath: root,
      sourceFolderPaths: [root],
      primaryMemberId: "B",
      members,
    },
  };
  const first = await applyProjectMutation(settings, request);
  assert.equal(first.result.status, "applied");
  assert.equal(
    new Set(first.result.project!.members!.map((member) => projectMemberKey(member))).size,
    3,
  );
  assert.deepEqual((await applyProjectMutation(first.next!, request)).result, first.result);
  const changed = await applyProjectMutation(first.next!, {
    ...request,
    operationId: "edit-mixed",
    expectedRevision: 1,
    project: {
      ...first.result.project!,
      primaryMemberId: "A-draft",
      members: members.map((member) => ({
        ...member,
        id: `${member.id}-draft`,
        description: "edited",
      })),
      memberOrder: undefined,
    },
  });
  // Caller IDs are replaced by the existing composite member identity, never by path alone.
  assert.equal(changed.result.status, "applied");
  assert.deepEqual(
    changed.result.project!.members!.map((member) => member.id),
    ["local", "A", "B"],
  );
  const forged = structuredClone(request);
  forged.project.members[1]!.source = { ...members[1]!.source, deviceId: "missing" } as never;
  assert.equal((await applyProjectMutation(settings, forged)).result.status, "validation_failed");
});

test("the explicit display order is independent from the primary member and project identity", async () => {
  const members = ["front", "back", "docs"].map((id) => ({
    id,
    path: `/fixture/${id}`,
    role: "",
    label: "",
    description: id,
    enabled: true,
  }));
  const create = {
    type: "save" as const,
    operationId: "primary-create",
    projectId: "primary",
    expectedRevision: null,
    project: {
      id: "primary",
      name: "Primary",
      workspaceIdentity: "fixture-remote-identity",
      primaryFolderPath: members[0]!.path,
      sourceFolderPaths: members.map((member) => member.path),
      members,
      primaryMemberId: "front",
    },
  };
  const initial = await applyProjectMutation(appSettingsSchema.parse({}), create);
  assert.equal(initial.result.status, "applied");
  const saved = initial.result.project!;
  const changed = await applyProjectMutation(initial.next!, {
    ...create,
    operationId: "primary-change",
    expectedRevision: 1,
    project: { ...saved, primaryMemberId: "back", memberOrder: ["docs", "front", "back"] },
  });
  assert.equal(changed.result.status, "applied");
  assert.equal(changed.result.project!.primaryMemberId, "back");
  assert.deepEqual(changed.result.project!.memberOrder, ["docs", "front", "back"]);
  assert.equal(projectDefinitionKey(changed.result.project!), projectDefinitionKey(saved));
  assert.equal(changed.result.project!.primaryFolderPath, saved.primaryFolderPath);
  assert.deepEqual(changed.result.project!.members, members);
  const context = buildProjectContextSnapshot(changed.next!, {
    workspacePath: saved.primaryFolderPath,
    workspaceIdentity: saved.workspaceIdentity,
  });
  assert.equal(context?.execution.workspacePath, members[1]!.path);
});

test("project commands persist member identity, CAS, replay and unrelated settings under two owners", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-project-editor-"));
  const previous = process.env.LCODE_DESKTOP_HOME_DIR;
  process.env.LCODE_DESKTOP_HOME_DIR = directory;
  try {
    const front = join(directory, "frontend");
    const back = join(directory, "backend");
    await Promise.all([mkdir(front), mkdir(back)]);
    const first = createSettingService();
    const second = createSettingService();
    const create = {
      type: "save" as const,
      operationId: "create",
      projectId: "shop",
      expectedRevision: null,
      project: {
        id: "shop",
        name: "商城",
        primaryFolderPath: front,
        sourceFolderPaths: [front, back],
      },
    };
    const saved = await first.mutateProject(create);
    assert.equal(saved.status, "applied");
    assert.equal(saved.project?.revision, 1);
    assert.equal(saved.project?.members?.length, 2);
    assert.deepEqual(await createSettingService().mutateProject(create), saved);
    await assert.rejects(
      first.mutateProject({ ...create, project: { ...create.project, name: "reuse" } }),
      /reused/,
    );
    const updates = await Promise.all(
      [first, second].map((owner, i) =>
        owner.mutateProject({
          ...create,
          operationId: `edit-${i}`,
          expectedRevision: 1,
          project: { ...saved.project!, name: `Name ${i}` },
        }),
      ),
    );
    assert.deepEqual(updates.map((result) => result.status).sort(), ["applied", "conflict"]);
    const latest = (await first.get()).projectDefinitions!.projects[0]!;
    assert.deepEqual(latest.members, saved.project?.members);
    const badPrimary = await second.mutateProject({
      ...create,
      operationId: "primary",
      expectedRevision: 2,
      project: { ...latest, primaryFolderPath: back, sourceFolderPaths: [back, front] },
    });
    assert.equal(badPrimary.status, "validation_failed");
    const missing = await second.mutateProject({
      ...create,
      operationId: "missing",
      expectedRevision: 2,
      project: {
        ...latest,
        sourceFolderPaths: [front, back, join(directory, "missing")],
        members: undefined,
        memberOrder: undefined,
      },
    });
    assert.equal(missing.status, "validation_failed");
    await first.update({ recentProjects: [front] });
    await assert.rejects(first.update({ localProjects: [] }), /project command/i);
    await second.mutateProject({
      type: "remove",
      projectId: "shop",
      expectedRevision: 2,
      operationId: "remove",
    });
    const settings = await first.get();
    assert.equal(settings.localProjects.length, 0);
    assert.equal(settings.projectDefinitions?.projects.length, 0);
    assert.equal(settings.recentProjects.includes(front), false);
  } finally {
    if (previous === undefined) delete process.env.LCODE_DESKTOP_HOME_DIR;
    else process.env.LCODE_DESKTOP_HOME_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  }
});

test("remote definitions with identical paths retain separate identities and local projection", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-remote-project-editor-"));
  const previous = process.env.LCODE_DESKTOP_HOME_DIR;
  process.env.LCODE_DESKTOP_HOME_DIR = directory;
  try {
    const owner = createSettingService();
    for (const id of ["remote-a", "remote-b"])
      assert.equal(
        (
          await owner.mutateProject({
            type: "save",
            operationId: id,
            expectedRevision: null,
            projectId: id,
            project: {
              id,
              name: id,
              primaryFolderPath: "/data",
              sourceFolderPaths: ["/data", "/api"],
              workspaceIdentity: id,
            },
          })
        ).status,
        "applied",
      );
    const settings = await createSettingService().get();
    assert.equal(settings.localProjects.length, 0);
    assert.equal(settings.projectDefinitions?.projects.length, 2);
  } finally {
    if (previous === undefined) delete process.env.LCODE_DESKTOP_HOME_DIR;
    else process.env.LCODE_DESKTOP_HOME_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  }
});

test("independent combinations can share a base project and preserve its path fallback", async () => {
  const directory = await mkdtemp(join(tmpdir(), "project-combinations-"));
  try {
    const [basePath, firstPath, secondPath] = (await Promise.all(
      (["base", "first", "second"] as const).map(async (name) => {
        const path = join(directory, name);
        await mkdir(path);
        return path;
      }),
    )) as [string, string, string];
    let settings = appSettingsSchema.parse({});
    const create = async (id: string, paths: string[], baseProjectId?: string) => {
      const mutation = {
        type: "save" as const,
        projectId: id,
        operationId: id,
        expectedRevision: null,
        project: {
          id,
          name: id,
          primaryFolderPath: paths[0]!,
          sourceFolderPaths: paths,
          baseProjectId,
        },
      };
      const { next, result } = await applyProjectMutation(settings, mutation);
      assert.equal(result.status, "applied", result.reason);
      settings = appSettingsSchema.parse(next);
      assert.deepEqual(await applyProjectMutation(settings, mutation), { result });
    };
    const first = projectCombinationId("first");
    const second = projectCombinationId("second");
    await create("main", [basePath]);
    await create(first, [basePath, firstPath], "main");
    await create(second, [basePath, secondPath], "main");
    assert.deepEqual(
      settings.localProjects.map(({ id }) => id),
      ["main"],
    );
    const projects = settings.projectDefinitions!.projects;
    assert.equal(findProjectDefinition(projects, basePath)?.id, "main");
    assert.deepEqual(
      findProjectDefinition(projects, basePath, undefined, first)?.sourceFolderPaths,
      [basePath, firstPath],
    );
    assert.deepEqual(
      findProjectDefinition(projects, basePath, undefined, second)?.sourceFolderPaths,
      [basePath, secondPath],
    );
    assert.equal(findProjectDefinition(projects, firstPath, undefined, first), undefined);
    assert.deepEqual(
      buildProjectContextSnapshot(settings, {
        workspacePath: basePath,
        projectCombinationId: first,
      })?.members.map((member) => member.workspacePath),
      [basePath, firstPath],
    );
    assert.deepEqual(
      buildProjectContextSnapshot(settings, {
        workspacePath: basePath,
        projectCombinationId: second,
      })?.members.map((member) => member.workspacePath),
      [basePath, secondPath],
    );
    assert.throws(
      () =>
        buildProjectContextSnapshot(settings, {
          workspacePath: firstPath,
          projectCombinationId: second,
        }),
      /unavailable for this workspace/,
    );
    const removeBase = {
      type: "remove",
      projectId: "main",
      expectedRevision: 1,
      operationId: "remove-base",
    } as const;
    assert.equal((await applyProjectMutation(settings, removeBase)).result.status, "conflict");
    settings.recentProjects = [basePath, firstPath, secondPath];
    const removed = await applyProjectMutation(settings, {
      type: "remove",
      projectId: first,
      expectedRevision: 1,
      operationId: "remove-combination",
    });
    assert.equal(removed.result.status, "applied");
    assert.deepEqual(removed.next?.recentProjects, [basePath, firstPath, secondPath]);
    assert.deepEqual(
      removed.next?.projectDefinitions?.projects.map(({ id }) => id),
      [second, "main"],
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("combination rules are frozen only for their saved members and mutation retries are idempotent", async () => {
  const base = { id: "base", name: "A", primaryFolderPath: "/a", sourceFolderPaths: ["/a"] };
  const combo = {
    ...base,
    id: projectCombinationId("ab"),
    baseProjectId: base.id,
    sourceFolderPaths: ["/a", "/b"],
    members: [
      { id: "a", path: "/a" },
      { id: "b", path: "/b" },
    ],
  };
  const current = appSettingsSchema.parse({
    projectDefinitions: {
      version: 1,
      projects: [base, combo, { ...combo, id: projectCombinationId("ac") }],
    },
  });
  const request = {
    type: "setCombinationRule",
    projectId: combo.id,
    operationId: "rule-op",
    expectedRevision: 0,
    content: "Test B before A",
    memberIds: ["a", "b"],
  } as const;
  const command = { ...request, memberIds: [...request.memberIds] };
  const { next, result } = await applyProjectMutation(current, command);
  assert.equal(result.status, "applied");
  assert.deepEqual((await applyProjectMutation(next!, command)).result, result);
  const snapshot = (id?: string) =>
    buildProjectContextSnapshot(next!, { workspacePath: "/a", projectCombinationId: id });
  assert.equal(snapshot(combo.id)?.combinationRule, request.content);
  assert.equal(snapshot()?.combinationRule, undefined);
  assert.equal(snapshot(projectCombinationId("ac"))?.combinationRule, undefined);
  const historical = snapshot(combo.id);
  next!.projectDefinitions!.projects.find((p) => p.id === combo.id)!.members![1]!.enabled = false;
  assert.equal(snapshot(combo.id)?.combinationRule, undefined);
  assert.equal(historical?.combinationRule, request.content);
});
