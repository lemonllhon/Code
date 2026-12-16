import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LCODE_AGENT_PROVIDER } from "@lcode/shared";
import { SPECIALIST_ROLE_PRESETS } from "@lcode/shared/specialist-role-presets";
import { createSubagentsService } from "./subagentsService.js";

test("SubagentsService provides 10 built-in enhanced specialist roles, model overrides, autoRoleDelegation, and LCode role import", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode-role-bundle-"));
  const homeDir = join(root, "home");
  const workspacePath = join(root, "workspace");

  try {
    await mkdir(workspacePath, { recursive: true });

    const service = createSubagentsService({
      homeDir,
      isDesktopRuntime: true,
    });

    // 1. 开箱即内置 10 个增强版专业角色 + 2 个通用内置，默认自动分工为 true
    const initial = await service.list({ workspacePath, provider: LCODE_AGENT_PROVIDER });
    assert.equal(initial.autoRoleDelegation, true);
    assert.equal(initial.agents.length, 2 + SPECIALIST_ROLE_PRESETS.length);

    const builtInReviewer = initial.agents.find((agent) => agent.name === "reviewer");
    assert.ok(builtInReviewer);
    assert.equal(builtInReviewer.source, "built-in");
    assert.equal(builtInReviewer.enabled, true);
    assert.deepEqual(builtInReviewer.disallowedTools, [
      "Edit",
      "Write",
      "NotebookEdit",
      "ApplyPatch",
    ]);
    assert.equal(builtInReviewer.permissionMode, "plan");
    assert.equal(builtInReviewer.maxTurns, 20);
    const builtInBackend = initial.agents.find((agent) => agent.name === "backend");
    assert.equal(builtInBackend?.permissionMode, undefined);
    assert.equal(builtInBackend?.maxTurns, 28);

    // 2. 支持单独启停内置专业角色、覆写模型以及切换自动分工
    await service.setEnabled({ agentId: builtInReviewer.id, enabled: false });
    const afterDisable = await service.list({ workspacePath, provider: LCODE_AGENT_PROVIDER });
    assert.equal(afterDisable.agents.find((agent) => agent.name === "reviewer")?.enabled, false);
    await service.setEnabled({ agentId: builtInReviewer.id, enabled: true });

    await service.setBuiltInModelOverride({
      agentName: "architect",
      modelSelection: { providerId: "openai", modelId: "gpt-5.4" },
    });
    const afterOverride = await service.list({ workspacePath, provider: LCODE_AGENT_PROVIDER });
    assert.equal(
      afterOverride.agents.find((agent) => agent.name === "architect")?.modelSelection?.modelId,
      "gpt-5.4",
    );

    await service.setAutoRoleDelegation({ enabled: false });
    assert.equal(
      (await service.list({ workspacePath, provider: LCODE_AGENT_PROVIDER })).autoRoleDelegation,
      false,
    );
    await service.setAutoRoleDelegation({ enabled: true });

    // 3. 批量导入 LCode 角色（支持覆盖内置同名角色、拒绝核心保留名与非法名、默认跳过已存在文件）
    const importResult = await service.importRoles({
      scope: "user",
      roles: [
        {
          name: "reviewer",
          description: "团队定制代码审查专家",
          systemPrompt: "重点审查并发与状态一致性。",
          color: "orange",
          disallowedTools: ["Edit", "Write", "NotebookEdit"],
        },
        {
          name: "perf_specialist",
          description: "性能优化专家",
          systemPrompt: "先建立基准再优化热路径。",
          color: "green",
        },
        {
          name: "Explore",
          description: "保留名冲突",
          systemPrompt: "should fail",
        },
        {
          name: "bad name!",
          description: "非法名",
          systemPrompt: "should fail",
        },
      ],
    });
    assert.deepEqual(importResult.imported.sort(), ["perf_specialist", "reviewer"]);
    assert.deepEqual(importResult.skipped, []);
    assert.deepEqual(importResult.failed.map((item) => item.name).sort(), ["Explore", "bad name!"]);

    // 重复导入默认跳过；overwrite=true 允许覆盖更新
    const duplicateImport = await service.importRoles({
      scope: "user",
      roles: [
        {
          name: "perf_specialist",
          description: "新描述",
          systemPrompt: "新提示词",
        },
      ],
    });
    assert.deepEqual(duplicateImport.imported, []);
    assert.deepEqual(duplicateImport.skipped, ["perf_specialist"]);

    const overwriteImport = await service.importRoles({
      scope: "user",
      overwrite: true,
      roles: [
        {
          name: "perf_specialist",
          description: "覆盖后的性能优化专家",
          systemPrompt: "带基线回归验证。",
        },
      ],
    });
    assert.deepEqual(overwriteImport.imported, ["perf_specialist"]);

    // settingsUserOnly 模式下自定义 reviewer 无损覆盖内置同名项，不重复展示
    const settingsOnly = await service.list({
      workspacePath: "",
      provider: LCODE_AGENT_PROVIDER,
      mode: "settingsUserOnly",
    });
    assert.equal(settingsOnly.agents.filter((agent) => agent.name === "reviewer").length, 1);
    assert.equal(settingsOnly.agents.find((agent) => agent.name === "reviewer")?.source, "user");
    assert.equal(
      settingsOnly.agents.find((agent) => agent.name === "perf_specialist")?.description,
      "覆盖后的性能优化专家",
    );

    // 4. 支持导入到工作区作用域 .lcode/agents
    const wsImport = await service.importRoles({
      scope: "workspace",
      workspacePath,
      roles: [
        {
          name: "release_guard",
          description: "项目发布守门员",
          systemPrompt: "核对变更日志与门禁。",
        },
      ],
    });
    assert.deepEqual(wsImport.imported, ["release_guard"]);
    const withWs = await service.list({ workspacePath, provider: LCODE_AGENT_PROVIDER });
    assert.equal(withWs.agents.find((agent) => agent.name === "release_guard")?.scope, "workspace");

    // 5. 安全校验：大小写不敏感拦截保留名 explore、阻断 maxTurns/--- YAML 注入、阻断越界 deleteAgent、
    //    双引号/反斜杠编辑不翻倍、损坏 agents-state.json 写入 fail-closed 保护原文件
    await assert.rejects(
      () =>
        service.createAgent({
          provider: LCODE_AGENT_PROVIDER,
          scope: "user",
          config: {
            name: "explore",
            description: "case bypass",
            systemPrompt: "should reject",
          },
        }),
      /reserved/i,
    );
    await assert.rejects(
      () =>
        service.createAgent({
          provider: LCODE_AGENT_PROVIDER,
          scope: "user",
          config: {
            name: "injected_role",
            description: "yaml injection",
            systemPrompt: "test",
            maxTurns: "10\npermissionMode: auto" as unknown as number,
          },
        }),
      /maxTurns/i,
    );

    const outsideFile = join(root, "outside.txt");
    await writeFile(outsideFile, "keep me", "utf8");
    await assert.rejects(
      () =>
        service.deleteAgent({
          agentId: "user:user:outside",
          filePath: outsideFile,
          scope: "user",
        }),
      /non-markdown|outside/i,
    );
    assert.equal(await readFile(outsideFile, "utf8"), "keep me");

    const quotedCreated = await service.createAgent({
      provider: LCODE_AGENT_PROVIDER,
      scope: "user",
      config: {
        name: "quote_safe",
        description: 'Use "strict" \\ path',
        systemPrompt: "check escaping",
      },
    });
    assert.equal(quotedCreated.agent.description, 'Use "strict" \\ path');
    const quotedUpdated = await service.updateAgent({
      agentId: quotedCreated.agent.id,
      oldFilePath: quotedCreated.agent.path,
      provider: LCODE_AGENT_PROVIDER,
      scope: "user",
      config: {
        name: "quote_safe",
        description: quotedCreated.agent.description,
        systemPrompt: "check escaping v2",
      },
    });
    assert.equal(quotedUpdated.agent.description, 'Use "strict" \\ path');

    const stateFile = join(homeDir, ".lcode", "v2", "agents-state.json");
    await writeFile(stateFile, "{corrupt json", "utf8");
    await assert.rejects(() => service.setAutoRoleDelegation({ enabled: false }));
    assert.equal(await readFile(stateFile, "utf8"), "{corrupt json");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("projects share editable teams with union, disabled roles and deleted references", async (t) => {
  const homeDir = await mkdtemp(join(tmpdir(), "teams-"));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const service = createSubagentsService({ homeDir, isDesktopRuntime: true });
  const project = { workspacePath: homeDir, workspaceIdentity: "host-a" };
  const initial = await service.list(project);
  assert.deepEqual(
    new Set(initial.roleTeams?.flatMap((team) => team.roles)),
    new Set(SPECIALIST_ROLE_PRESETS.map((role) => role.name)),
  );
  await service.mutateRoleTeam({
    type: "select",
    ...project,
    teamIds: ["frontend", "backend", "frontend"],
  });
  const selected = await service.list(project);
  assert.equal(selected.agents.length, 8);
  assert.deepEqual(selected.selectedTeamIds, ["frontend", "backend"]);
  assert.equal((await service.list({ ...project, workspaceIdentity: "host-b" })).agents.length, 12);
  assert.equal((await service.list({ ...project, mode: "teamManagement" })).agents.length, 12);
  await service.setEnabled({
    agentId: selected.agents.find((a) => a.name === "tester")!.id,
    enabled: false,
  });
  assert.equal((await service.list(project)).agents.filter((a) => a.enabled).length, 7);
  await service.mutateRoleTeam({ type: "save", id: "backend", name: "API", roles: ["backend"] });
  assert.equal((await service.list(project)).agents.length, 7);
  for (const id of ["backend", "frontend"]) await service.mutateRoleTeam({ type: "delete", id });
  const missing = await service.list(project);
  assert.equal(missing.agents.length, 2);
  assert.equal(missing.selectedTeamIds?.length, 2);
  await service.mutateRoleTeam({ type: "select", ...project, teamIds: [] });
  assert.equal((await service.list(project)).agents.length, 12);
  await service.mutateRoleTeam({ type: "save", name: "QA", roles: ["Tester", "tester"] });
  assert.deepEqual((await service.list(project)).roleTeams?.find((t) => t.name === "QA")?.roles, [
    "tester",
  ]);
});

test("model plans persist alongside team updates and protect referenced plans", async (t) => {
  const homeDir = await mkdtemp(join(tmpdir(), "plans-"));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const service = createSubagentsService({ homeDir, isDesktopRuntime: true });
  const project = { workspacePath: homeDir };
  const model = {
    providerId: "example",
    modelId: "sample",
    options: { reasoningLevel: "high", speed: "fast" },
  };
  await service.mutateModelPlan({
    type: "save",
    plan: { name: "Shared", defaultModel: model },
  });
  const id = (await service.list(project)).modelPlans?.plans[0]?.id;
  assert.ok(id);
  await Promise.all([
    service.mutateModelPlan({ type: "project", ...project, id }),
    service.mutateRoleTeam({ type: "select", ...project, teamIds: ["frontend"] }),
    service.mutateModelPlan({
      type: "inherit",
      agentId: "built-in:built-in:tester",
      enabled: true,
      reasoningLevel: "high",
    }),
  ]);
  await assert.rejects(service.mutateModelPlan({ type: "delete", id }));
  const result = await createSubagentsService({ homeDir, isDesktopRuntime: true }).list(project);
  assert.deepEqual(result.selectedTeamIds, ["frontend"]);
  assert.equal(result.modelPlans?.projects[homeDir], id);
  assert.deepEqual(result.modelPlans?.plans[0]?.defaultModel, model);
  assert.equal(result.modelPlans?.inherit["built-in:built-in:tester"]?.reasoningLevel, "high");
  await service.mutateModelPlan({ type: "project", ...project });
  await service.mutateModelPlan({ type: "delete", id });
  assert.deepEqual((await service.list(project)).modelPlans?.plans, []);
});

test("extra members are isolated and renamed user roles keep references", async (t) => {
  const homeDir = await mkdtemp(join(tmpdir(), "rename-role-"));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const service = createSubagentsService({ homeDir, isDesktopRuntime: true });
  const workspacePath = join(homeDir, "project");
  const config = { name: "qa_custom", description: "test", systemPrompt: "check" };
  const { agent } = await service.createAgent({
    scope: "user",
    provider: LCODE_AGENT_PROVIDER,
    config,
  });
  await service.mutateRoleTeam({
    type: "select",
    workspacePath,
    teamIds: ["frontend"],
    extraRoles: [agent.name],
  });
  await service.mutateRoleTeam({ type: "save", name: "Custom", roles: [agent.name] });
  await service.mutateModelPlan({
    type: "save",
    plan: { name: "test", roleRules: { [agent.id]: { mode: "parent", reasoningLevel: "high" } } },
  });
  const { agent: next } = await service.updateAgent({
    agentId: agent.id,
    scope: "user",
    oldFilePath: agent.path,
    provider: LCODE_AGENT_PROVIDER,
    config: { ...config, name: "qa_new" },
  });
  const result = await service.list({ workspacePath });
  assert.ok(result.agents.some((item) => item.id === next.id));
  assert.deepEqual(result.roleTeams?.find((team) => team.name === "Custom")?.roles, [next.name]);
  assert.equal(result.modelPlans?.plans[0]?.roleRules?.[next.id]?.mode, "parent");
  await service.mutateRoleTeam({ type: "select", workspacePath, teamIds: [] });
  const single = await service.list({ workspacePath });
  assert.deepEqual(single.projectExtraRoles?.[workspacePath], [next.name]);
  assert.deepEqual(
    single.userAgents.map((item) => item.name),
    [next.name],
  );
  assert.equal(single.agents.length, 3);
  await service.mutateRoleTeam({ type: "select", workspacePath, teamIds: [], extraRoles: [] });
  assert.equal((await service.list({ workspacePath })).agents.length, 13);
});

test("exclusive groups require project grants even for ordinary team members", async (t) => {
  const homeDir = await mkdtemp(join(tmpdir(), "project-grants-"));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const service = createSubagentsService({ homeDir, isDesktopRuntime: true });
  const project = { workspacePath: homeDir, workspaceIdentity: "host-a" };
  const allowed = async (identity = "host-a") =>
    (await service.list({ ...project, workspaceIdentity: identity })).agents.some(
      (a) => a.name === "tester",
    );
  await service.mutateRoleTeam({
    type: "select",
    ...project,
    teamIds: ["frontend"],
    extraRoles: ["tester"],
  });
  await service.mutateRoleTeam({
    type: "save",
    exclusive: true,
    name: "Restricted",
    roles: ["tester"],
  });
  assert.equal(await allowed(), false);
  assert.equal(await allowed("host-b"), false);
  await service.mutateRoleTeam({ type: "exclusive", ...project, roles: ["tester"] });
  assert.equal(await allowed(), true);
  assert.equal(await allowed("host-b"), false);
  await assert.rejects(
    service.mutateRoleTeam({ type: "exclusive", ...project, roles: [], expectedRoles: [] }),
    /conflict/,
  );
  assert.equal(await allowed(), true);
  await assert.rejects(
    service.mutateRoleTeam({ type: "exclusive", ...project, roles: ["backend"] }),
  );
  await service.mutateRoleTeam({ type: "select", ...project, teamIds: [] });
  assert.equal(await allowed(), true);
  assert.deepEqual((await service.list(project)).agents.map((a) => a.name).sort(), [
    "Explore",
    "general-purpose",
    "tester",
  ]);
  await service.mutateRoleTeam({ type: "exclusive", ...project, roles: [] });
  assert.equal(await allowed(), false);
  assert.equal((await service.list(project)).agents.length, 11);
});

test("isolated roles require explicit project membership and can return to ordinary use", async (t) => {
  const homeDir = await mkdtemp(join(tmpdir(), "isolated-role-"));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const service = createSubagentsService({ homeDir, isDesktopRuntime: true });
  const project = { workspacePath: homeDir, workspaceIdentity: "a" };
  const config = {
    name: "private_qa",
    description: "test",
    systemPrompt: "review",
    isolated: true,
  };
  const provider = LCODE_AGENT_PROVIDER;
  const { agent } = await service.createAgent({ config, provider });
  assert.equal(agent.isolated, true);
  const visible = async (workspaceIdentity = "a") =>
    (await service.list({ ...project, workspaceIdentity })).userAgents.length;
  assert.equal(await visible(), 0);
  assert.equal(
    (await service.list({ ...project, mode: "teamManagement" })).userAgents[0]?.isolated,
    true,
  );
  await service.mutateRoleTeam({
    type: "select",
    ...project,
    teamIds: [],
    extraRoles: [agent.name],
  });
  assert.equal(await visible(), 1);
  assert.equal(await visible("b"), 0);
  await service.mutateRoleTeam({ type: "select", ...project, teamIds: ["frontend"] });
  await service.mutateRoleTeam({
    type: "individual",
    ...project,
    expectedRoles: [agent.name],
    roles: ["backend"],
  });
  assert.deepEqual((await service.list(project)).selectedTeamIds, ["frontend"]);
  await assert.rejects(
    service.mutateRoleTeam({
      type: "individual",
      ...project,
      expectedRoles: [agent.name],
      roles: [],
    }),
    /conflict/,
  );
  await service.mutateRoleTeam({ type: "select", ...project, teamIds: [], extraRoles: [] });
  assert.equal(await visible(), 0);
  const { agent: ordinary } = await service.updateAgent({
    provider,
    agentId: agent.id,
    oldFilePath: agent.path,
    config: { ...config, isolated: false },
  });
  assert.equal(await visible(), 1);
  await service.updateAgent({ provider, agentId: ordinary.id, oldFilePath: ordinary.path, config });
  assert.equal(await visible(), 0);
});

test("deleteAgent cleans custom role bindings without dropping built-in override references", async (t) => {
  const homeDir = await mkdtemp(join(tmpdir(), "delete-role-refs-"));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const service = createSubagentsService({ homeDir, isDesktopRuntime: true });
  const provider = LCODE_AGENT_PROVIDER;
  const projectA = { workspacePath: join(homeDir, "proj-a") };
  const projectB = { workspacePath: join(homeDir, "proj-b") };

  // 1. 纯自定义隔离角色被单独角色、项目专属、团队、禁用列表与模型方案引用后删除，清理全部幽灵引用
  const { agent: custom } = await service.createAgent({
    provider,
    scope: "user",
    config: {
      name: "temp_specialist",
      description: "Temporary isolated specialist",
      systemPrompt: "Handle isolated task",
      isolated: true,
    },
  });
  await service.mutateRoleTeam({
    type: "individual",
    ...projectA,
    roles: ["temp_specialist"],
  });
  // 单独配置这 1 个角色时，proj-a 仅启用 2 个核心角色 + temp_specialist
  assert.equal((await service.list(projectA)).agents.length, 3);

  await service.mutateRoleTeam({
    type: "save",
    name: "Temp Exclusive",
    exclusive: true,
    roles: ["temp_specialist"],
  });
  await service.mutateRoleTeam({
    type: "exclusive",
    ...projectB,
    roles: ["temp_specialist"],
  });
  assert.equal((await service.list(projectB)).agents.length, 3);

  await service.mutateModelPlan({
    type: "save",
    plan: {
      name: "Custom Plan",
      roleRules: { [custom.id]: { mode: "parent", reasoningLevel: "high" } },
    },
  });
  await service.setEnabled({ agentId: custom.id, enabled: false });

  await service.deleteAgent({
    agentId: custom.id,
    filePath: custom.path,
    scope: "user",
  });

  const afterCustomDeleteA = await service.list(projectA);
  const afterCustomDeleteB = await service.list(projectB);
  assert.equal(afterCustomDeleteA.projectExtraRoles?.[projectA.workspacePath], undefined);
  assert.equal(afterCustomDeleteB.projectExclusiveRoles?.[projectB.workspacePath], undefined);
  assert.deepEqual(
    afterCustomDeleteA.roleTeams?.find((team) => team.name === "Temp Exclusive")?.roles,
    [],
  );
  assert.equal(afterCustomDeleteA.modelPlans?.plans[0]?.roleRules?.[custom.id], undefined);
  // 幽灵引用清除后，proj-a 与 proj-b 均自动恢复全部 12 个默认可用角色（2 核心 + 10 内置专业）
  assert.equal(afterCustomDeleteA.agents.length, 12);
  assert.equal(afterCustomDeleteB.agents.length, 12);

  // 重新新建同名隔离角色时，不得被历史残留静默授权
  await service.createAgent({
    provider,
    scope: "user",
    config: {
      name: "temp_specialist",
      description: "Recreated isolated specialist",
      systemPrompt: "Must stay isolated",
      isolated: true,
    },
  });
  assert.equal(
    (await service.list(projectA)).agents.some((a) => a.name === "temp_specialist"),
    false,
  );
  assert.equal(
    (await service.list(projectB)).agents.some((a) => a.name === "temp_specialist"),
    false,
  );

  // 2. 删除覆写内置角色（frontend）的用户副本时，保留项目与团队对 frontend 的引用以无缝回落内置角色
  const { agent: frontendCopy } = await service.createAgent({
    provider,
    scope: "user",
    config: {
      name: "frontend",
      description: "Custom frontend override",
      systemPrompt: "Custom frontend prompt",
      isolated: false,
    },
  });
  await service.mutateRoleTeam({
    type: "individual",
    ...projectA,
    roles: ["frontend"],
  });
  await service.deleteAgent({
    agentId: frontendCopy.id,
    filePath: frontendCopy.path,
    scope: "user",
  });
  const afterBuiltInRestore = await service.list(projectA);
  assert.deepEqual(afterBuiltInRestore.projectExtraRoles?.[projectA.workspacePath], ["frontend"]);
  const restoredFrontend = afterBuiltInRestore.agents.find((a) => a.name === "frontend");
  assert.equal(restoredFrontend?.source, "built-in");
});
