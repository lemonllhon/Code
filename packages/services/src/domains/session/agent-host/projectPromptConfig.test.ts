import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { LCodeProjectPromptConfigParams, LCodeProjectPromptConfigInput } from "@lcode/shared";
import { createPromptFileOperations } from "#src/foundation/file/promptFiles.js";
import { handleProjectPromptConfig } from "./projectPromptConfig.js";
import { handleCombinationRule } from "./projectPromptCombination.js";
import {
  attachProjectPromptSettingsRelay,
  createProjectPromptResolver,
  dispatchProjectPromptRequest,
} from "./projectPromptHost.js";
import { ServiceCollection } from "#src/di/collection.js";
import { applyProjectMutation } from "#src/domains/settings/app-settings/projectMutations.js";
import {
  buildRemoteWorkspaceIdentity,
  projectContextForDefinition,
  type AppSettings,
  type LCodeWorkspaceRef,
} from "@lcode/shared";
import { createProjectPromptSettingsRelay } from "./projectPromptCombination.js";

const workspace = { workspacePath: "/a", workspaceKey: "/a" };
const sessionId = "s";

test("scoped file owner preserves versions, hides foreign entries and rejects stale or forged edits", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "learn-host-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = createPromptFileOperations(join(root, "library.json"));
  for (const project of ["/a", "/private"]) {
    const { revision } = await files.readPromptLibrary();
    await files.changePromptLibrary({
      expectedRevision: revision,
      change: { kind: "savePrompt", title: project, folders: ["group"], project, content: project },
    });
  }
  await files.changePromptLibrary({
    expectedRevision: (await files.readPromptLibrary()).revision,
    change: { kind: "savePrompt", title: "shared", content: "shared", folders: [] },
  });
  const call = (input: LCodeProjectPromptConfigInput) =>
    handleProjectPromptConfig(
      { ...input, sessionId },
      workspace,
      files,
      async () => {
        throw new Error("settings unavailable");
      },
      () => {},
    );
  const before = await call({ action: "inspect", target: "prompt" });
  assert.ok(!JSON.stringify(before).includes("/private"));
  const [own, foreign, shared] = (await files.readPromptLibrary()).prompts;
  const apply = (id: string, revision: string, content: string) =>
    call({
      action: "apply",
      target: "prompt",
      expectedRevision: revision,
      changes: { id, content },
    });
  await assert.rejects(apply(foreign!.id, before.revision, "bad"), /unavailable/i);
  const saved = await apply(own!.id, before.revision, "next");
  assert.match(JSON.stringify(saved.snapshot), /next/);
  assert.equal((await apply(own!.id, saved.revision, "next")).revision, saved.revision);
  await assert.rejects(apply(own!.id, before.revision, "stale"), /conflict/i);
  const inspect = await call({ action: "inspect", target: "projectSettings" });
  const change = (changes: Record<string, unknown>) =>
    call({
      action: "apply",
      target: "projectSettings",
      expectedRevision: inspect.revision,
      changes,
    });
  await assert.rejects(change({ autoApply: false, project: "/private" }));
  assert.equal((await change({ autoApply: true })).revision, inspect.revision);
  assert.equal((await change({ autoApply: false })).snapshot.autoApply, false);
  const bindings = await call({ action: "inspect", target: "binding" });
  const req = {
    action: "apply",
    target: "binding",
    expectedRevision: bindings.revision,
    changes: {
      promptId: own!.id,
      selection: { providerId: "p", modelId: "m" },
      version: null,
      title: "use",
      makeDefault: false,
    },
  } as const;
  await assert.rejects(
    call({ ...req, changes: { ...req.changes, promptId: foreign!.id } }),
    /unavailable/i,
  );
  const policy = await call({ action: "inspect", target: "projectSettings" });
  await assert.rejects(
    call({
      action: "apply",
      target: "projectSettings",
      expectedRevision: policy.revision,
      changes: { fallback: { kind: "prompt", promptId: foreign!.id } },
    }),
    /unavailable/i,
  );
  assert.equal((await call({ action: "inspect", target: "binding" })).revision, bindings.revision);
  assert.match(JSON.stringify(await call(req)), /use/);
  const revision = (await call({ action: "inspect", target: "projectSettings" })).revision;
  const fallback = { kind: "prompt", promptId: shared!.id };
  assert.deepEqual(
    (
      await call({
        action: "apply",
        target: "projectSettings",
        expectedRevision: revision,
        changes: { fallback },
      })
    ).snapshot.fallback,
    fallback,
  );
  const isolated = await handleProjectPromptConfig(
    { action: "inspect", sessionId, target: "prompt" },
    {
      workspacePath: "/checkout",
      workspaceKey: "/checkout",
      executionSetRef: {
        projectId: "direct-multi",
        executionSetId: "a".repeat(32),
        origin: { workspacePath: "/a" },
        bindings: [
          { workspacePath: "/checkout", repositoryId: "a".repeat(32), bindingId: "b".repeat(32) },
        ],
      },
    },
    files,
    async () => assert.fail(),
    () => {},
  );
  assert.match(JSON.stringify(isolated.snapshot), /next/);
  assert.doesNotMatch(JSON.stringify(isolated.snapshot), /private/);
});

test("reverse RPC derives workspace from the live session and fails closed before calling owners", async () => {
  const params = { sessionId, action: "inspect", target: "prompt" };
  const responses: unknown[] = [];
  const errors: string[] = [];
  let scope: LCodeWorkspaceRef = workspace;
  let sessionKind = "interactive";
  let messages: unknown[] = [];
  const client = {
    request: async () => ({ session: { sessionId, sessionKind, workspace: scope }, messages }),
    respond: async (_id: number, value: unknown) => {
      responses.push(value);
    },
    respondError: async (_id: number, error: Error) => {
      errors.push(error.message);
    },
  };
  let calls = 0;
  const dispatch = (input: unknown, active = true) =>
    dispatchProjectPromptRequest(
      client as never,
      { id: 1, params: input },
      workspace,
      () => active,
      {
        resolveProjectPromptConfig: async (_request, trusted) => {
          calls++;
          assert.equal(trusted, scope);
          return { revision: "saved", snapshot: {} };
        },
      },
    );
  await dispatch(params);
  assert.equal(responses.length, 1);
  await dispatch({ ...params, project: "/private" });
  await dispatch({ ...params, sessionId: "foreign" });
  await dispatch(params, false);
  scope = { workspacePath: "/other", workspaceKey: "/other" };
  await dispatch(params);
  scope = { ...workspace, originWorkspacePath: "/private" };
  await dispatch(params);
  scope = { ...workspace, projectCombinationId: "project-combination:other" };
  await dispatch(params);
  scope = workspace;
  sessionKind = "subagent_child";
  await dispatch(params);
  assert.equal(errors.length, 7);
  assert.equal(calls, 1);
  sessionKind = "interactive";
  scope = { ...workspace, projectCombinationId: "project-combination:a" };
  const frozen = projectContextForDefinition(
    {
      id: scope.projectCombinationId!,
      name: "A",
      primaryFolderPath: "/a",
      sourceFolderPaths: ["/a", "/b"],
    },
    workspace,
  );
  messages = [
    {
      info: {
        role: "user",
        sessionId,
        metadata: {
          conversationInputIntent: { dispatch: { state: "drained" }, projectContext: frozen },
        },
      },
    },
  ];
  await dispatch(params);
  assert.equal(calls, 2);
  assert.equal(responses.length, 2);
  messages = [
    {
      info: {
        role: "user",
        sessionId,
        metadata: {
          conversationInputIntent: {
            projectContext: { ...frozen, executionSetId: "e".repeat(32) },
          },
        },
      },
    },
  ];
  await dispatch(params);
  assert.equal(responses.length, 2);
});

test("personal writes derive path and verify owner readback", async () => {
  let file = { path: "/profile/AGENTS.md", revision: null as string | null, content: "" };
  const files = {
    readInstructionFile: async () => file,
    saveInstructionFile: async (req: {
      expectedPath: string;
      expectedRevision: string | null;
      content: string;
    }) => {
      assert.equal(req.expectedPath, file.path);
      assert.equal(req.expectedRevision, file.revision);
      return (file = { ...file, revision: "v1", content: req.content });
    },
  };
  const call = (req: LCodeProjectPromptConfigParams) =>
    handleProjectPromptConfig(
      req,
      workspace,
      files as never,
      async () => {
        throw new Error();
      },
      () => {},
    );
  const read = await call({ action: "inspect", target: "personalRule", sessionId });
  const apply = {
    action: "apply",
    target: "personalRule",
    expectedRevision: read.revision,
    sessionId,
  } as const;
  await assert.rejects(call({ ...apply, changes: { path: "/private", content: "bad" } }));
  assert.equal((await call({ ...apply, changes: { content: "new" } })).snapshot.content, "new");
  await assert.rejects(call({ ...apply, changes: { content: "stale" } }), /conflict/i);
});

test("combination changes use project revision and only selected participating members", async () => {
  const combo = "project-combination:ab";
  const project = {
    id: combo,
    baseProjectId: "base",
    name: "AB",
    primaryFolderPath: "/a",
    sourceFolderPaths: ["/a", "/b"],
    revision: 1,
  };
  let settings = {
    localProjects: [],
    projectDefinitions: { version: 1, projects: [project] },
  } as unknown as AppSettings;
  const owner = {
    get: async () => settings,
    mutateProject: async (req: Parameters<typeof applyProjectMutation>[1]) => {
      const result = await applyProjectMutation(settings, req);
      if (result.next) settings = result.next;
      return result.result;
    },
  };
  const scope = { ...workspace, projectCombinationId: combo };
  const frozen = projectContextForDefinition(project, workspace);
  await assert.rejects(
    handleCombinationRule(
      owner,
      scope,
      { action: "inspect", sessionId, target: "combinationRule" },
      undefined,
      { ...frozen, members: frozen.members.slice(0, 1) },
    ),
    /scope|member/i,
  );
  const inspect = await handleCombinationRule(owner, scope, {
    action: "inspect",
    sessionId,
    target: "combinationRule",
  });
  const apply = {
    action: "apply",
    sessionId,
    target: "combinationRule",
    expectedRevision: inspect.revision,
  } as const;
  await assert.rejects(
    handleCombinationRule(owner, scope, {
      ...apply,
      changes: { content: "x", memberIds: ["foreign"] },
    }),
  );
  const result = await handleCombinationRule(
    owner,
    scope,
    {
      ...apply,
      changes: { content: "shared", memberIds: ["legacy-0", "legacy-1"] },
    },
    undefined,
    frozen,
  );
  assert.equal(result.snapshot.content, "shared");
  await assert.rejects(
    handleCombinationRule(owner, scope, { ...apply, changes: { content: "stale", memberIds: [] } }),
    /conflict/i,
  );
});

test("relay rejects a foreign same-device project and inconsistent source identity", async () => {
  const target = { kind: "wsl", distro: "test" } as const;
  const identity = (path: string) => buildRemoteWorkspaceIdentity(path, target);
  const other = {
    id: "other",
    name: "other",
    primaryFolderPath: "/b",
    sourceFolderPaths: ["/b", "/c"],
    workspaceIdentity: identity("/b"),
  };
  const settings = {
    get: async () =>
      ({ localProjects: [other], recentProjects: [], locale: "en-US" }) as AppSettings,
    mutateProject: async () => assert.fail(),
  };
  const relay = createProjectPromptSettingsRelay(settings, identity("/"));
  const req = { action: "inspect", sessionId, target: "combinationRule" } as const;
  const scope = {
    workspacePath: "/a",
    workspaceIdentity: identity("/a"),
    workspaceKey: identity("/a"),
  };
  const executionSetRef = {
    projectId: "other",
    executionSetId: "1".repeat(32),
    origin: { workspacePath: "/a", workspaceIdentity: identity("/a") },
    bindings: [
      {
        bindingId: "2".repeat(32),
        repositoryId: "3".repeat(32),
        workspacePath: "/a",
        workspaceIdentity: identity("/a"),
      },
    ],
  };
  await assert.rejects(async () => relay.combination({ ...scope, executionSetRef }, req));
  await assert.rejects(async () =>
    relay.combination({ ...scope, workspaceIdentity: identity("/b") }, req),
  );
  const direct = {
    workspacePath: "/b",
    workspaceIdentity: identity("/b"),
    workspaceKey: identity("/b"),
  };
  const authorized = createProjectPromptSettingsRelay(
    settings,
    identity("/"),
    async (origin, id) => {
      assert.equal(origin.workspaceKey, direct.workspaceKey);
      assert.equal(id, sessionId);
    },
  );
  const context = projectContextForDefinition(other, direct);
  const services = new ServiceCollection();
  const resolve = createProjectPromptResolver({} as never, {} as never, () => services);
  const detach = attachProjectPromptSettingsRelay(services, authorized);
  const second = attachProjectPromptSettingsRelay(services, {
    combination: () => assert.fail("wrong window"),
  });
  await assert.rejects(
    resolve(req, direct, () => {}, context),
    /ambiguous/i,
  );
  second();
  assert.equal((await resolve(req, direct, () => {}, context)).snapshot.content, "");
  detach();
  await assert.rejects(
    resolve(req, direct, () => {}, context),
    /unavailable/i,
  );
  assert.equal((await authorized.combination(direct, req, context)).snapshot.content, "");
  await assert.rejects(authorized.combination(direct, req), /frozen/i);
  await assert.rejects(
    authorized.combination(direct, req, { ...context, projectId: "replaced" }),
    /scope/i,
  );
});

test("ManagePromptConfig supports prompt creation, updates, archiving, version cleanup, groups, model context, and single-folder combination guard", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "learn-host-extended-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const baseFiles = createPromptFileOperations(join(root, "library.json"));
  const files = {
    ...baseFiles,
    readInstructionFile: async () => {
      // 全量盘点会读个人配置，测试不能读取当前用户的真实规则。
      throw new Error("No personal settings fixture");
    },
    readRuleSuggestions: async () => ({
      pending: [{ id: "sug-1", text: "Always run pnpm typecheck", count: 2, evidence: [] }],
    }),
  };
  const call = (
    input: LCodeProjectPromptConfigInput,
    extras?: Parameters<typeof handleProjectPromptConfig>[5],
  ) =>
    handleProjectPromptConfig(
      { ...input, sessionId },
      workspace,
      files as never,
      async () => {
        throw new Error("settings unavailable");
      },
      () => {},
      extras,
    );

  // 1. 新建分组与提示词、更新标题/正文/分组、删除版本、归档提示词与删除分组
  const p0 = await call({ action: "inspect", target: "prompt" });
  const g1 = await call({
    action: "apply",
    target: "prompt",
    expectedRevision: p0.revision,
    changes: { groupAction: "save", name: "Release", scope: "project" },
  });
  assert.match(JSON.stringify(g1.snapshot), /Release/);

  const created = await call({
    action: "apply",
    target: "prompt",
    expectedRevision: g1.revision,
    changes: {
      title: "Release Checklist",
      content: "Step 1: typecheck",
      folders: ["Release"],
      scope: "project",
    },
  });
  const createdId = (await baseFiles.readPromptLibrary()).prompts[0]!.id;
  const updated = await call({
    action: "apply",
    target: "prompt",
    expectedRevision: created.revision,
    changes: { id: createdId, title: "Release V2", content: "Step 1: typecheck\nStep 2: lint" },
  });
  assert.match(JSON.stringify(updated.snapshot), /Release V2/);

  const setGroupDefault = await call({
    action: "apply",
    target: "prompt",
    expectedRevision: updated.revision,
    changes: {
      groupAction: "save",
      name: "Release",
      previousFolders: ["Release"],
      scope: "project",
      defaultPromptId: createdId,
    },
  });
  assert.match(JSON.stringify(setGroupDefault.snapshot), new RegExp(createdId));

  const deletedVer = await call({
    action: "apply",
    target: "prompt",
    expectedRevision: setGroupDefault.revision,
    changes: { id: createdId, deleteVersion: 1 },
  });
  // 只剩 1 个版本时禁止再删版本
  await assert.rejects(
    call({
      action: "apply",
      target: "prompt",
      expectedRevision: deletedVer.revision,
      changes: { id: createdId, deleteVersion: 2 },
    }),
    /at least one version/i,
  );
  const archived = await call({
    action: "apply",
    target: "prompt",
    expectedRevision: deletedVer.revision,
    changes: { id: createdId, archive: true },
  });
  assert.doesNotMatch(JSON.stringify(archived.snapshot), new RegExp(createdId));

  const deletedGroup = await call({
    action: "apply",
    target: "prompt",
    expectedRevision: archived.revision,
    changes: { groupAction: "delete", folders: ["Release"], scope: "project" },
  });
  assert.doesNotMatch(JSON.stringify(deletedGroup.snapshot), /"Release"/);

  // 2. binding inspect 返回当前会话模型与可选模型，全量 inspect 返回 directoryRules 与待审建议
  const bindingInspect = await call(
    { action: "inspect", target: "binding" },
    {
      modelContext: {
        current: { providerId: "prov-1", modelId: "model-a" },
        available: [{ providerId: "prov-1", modelId: "model-a", label: "Model A" }],
      },
    },
  );
  assert.deepEqual(bindingInspect.snapshot.currentModel, {
    providerId: "prov-1",
    modelId: "model-a",
  });
  assert.equal((bindingInspect.snapshot.availableModels as unknown[]).length, 1);

  const fullInspect = await call({ action: "inspect" });
  const dirRules = fullInspect.snapshot.directoryRules as {
    members: Array<{ workspacePath: string; pendingSuggestions: Array<{ id: string }> }>;
  };
  assert.equal(dirRules.members[0]?.workspacePath, "/a");
  assert.equal(dirRules.members[0]?.pendingSuggestions[0]?.id, "sug-1");

  // 3. 单目录项目 inspect combinationRule 明确返回 supported: false，apply 直接拒绝
  const singleProject = {
    id: "single-1",
    name: "Solo",
    primaryFolderPath: "/a",
    sourceFolderPaths: ["/a"],
    revision: 1,
  };
  const singleOwner = {
    get: async () =>
      ({
        localProjects: [],
        projectDefinitions: { version: 1, projects: [singleProject] },
      }) as unknown as AppSettings,
    mutateProject: async () => assert.fail("Single-directory project must not call mutateProject"),
  };
  const singleInspect = await handleCombinationRule(singleOwner, workspace, {
    action: "inspect",
    sessionId,
    target: "combinationRule",
  });
  assert.equal(singleInspect.snapshot.supported, false);
  await assert.rejects(
    handleCombinationRule(singleOwner, workspace, {
      action: "apply",
      sessionId,
      target: "combinationRule",
      expectedRevision: singleInspect.revision,
      changes: { content: "Rule", memberIds: ["legacy-0"] },
    }),
    /multi-member/i,
  );
});
