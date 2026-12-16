import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SPECIALIST_ROLE_PRESETS } from "@lcode/shared/specialist-role-presets";
import { normalizeAgentProfiles } from "@lcode/core";
import { loadLCodeAgentProfiles, readLatestSubagentModelOverrides } from "./subagents.js";

test("loadLCodeAgentProfiles includes 10 built-in specialist roles, respects overrides/disables, and supports skipMigration hot-reads", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "lcode-bootstrap-role-roster-"));
  const storageRoot = join(tempRoot, "storage");
  const workingDirectory = join(tempRoot, "workspace");

  try {
    await mkdir(join(storageRoot, "agents"), { recursive: true });
    await mkdir(join(storageRoot, "v2"), { recursive: true });
    await mkdir(join(workingDirectory, ".lcode", "agents"), { recursive: true });

    // 1. 开箱默认加载全部 10 个内置增强版专业角色，默认自动分工开启
    const initial = await loadLCodeAgentProfiles({ storageRoot, workingDirectory });
    assert.equal(initial.autoRoleDelegation, true);
    assert.equal(initial.profiles.length, SPECIALIST_ROLE_PRESETS.length);
    const builtInReviewer = initial.profiles.find((p) => p.name === "reviewer");
    assert.equal(builtInReviewer?.source, "built-in");
    assert.deepEqual(builtInReviewer?.disallowedTools, [
      "Edit",
      "Write",
      "NotebookEdit",
      "ApplyPatch",
    ]);
    assert.equal(builtInReviewer?.permissionMode, "plan");
    assert.equal(builtInReviewer?.maxTurns, 20);
    const builtInPm = initial.profiles.find((p) => p.name === "product_manager");
    assert.equal(builtInPm?.permissionMode, "plan");
    assert.equal(builtInPm?.maxTurns, 12);
    const builtInBackend = initial.profiles.find((p) => p.name === "backend");
    assert.equal(builtInBackend?.permissionMode, undefined);
    assert.equal(builtInBackend?.maxTurns, 28);

    // 2. 模拟运行期用户覆盖 product_manager、禁用内置 devops、禁用同名工作区 ui_designer、覆写 architect 模型、关闭自动分工
    await writeFile(
      join(storageRoot, "agents", "product_manager.md"),
      [
        "---",
        "name: product_manager",
        "description: 自定义产品经理",
        "disallowedTools:",
        "  - Edit",
        "  - Write",
        "---",
        "",
        "按自定义产品规范梳理需求。",
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      join(workingDirectory, ".lcode", "agents", "ui_designer.md"),
      [
        "---",
        "name: ui_designer",
        "description: 被禁用的工作区设计师",
        "---",
        "",
        "不会生效。",
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      join(storageRoot, "v2", "agents-state.json"),
      JSON.stringify(
        {
          version: 2,
          autoRoleDelegation: false,
          builtInModelSelectionOverrides: {
            architect: { providerId: "openai", modelId: "gpt-5.4" },
          },
          disabledAgentIds: ["built-in:built-in:devops", "user:workspace:ui_designer"],
        },
        null,
        2,
      ),
      "utf8",
    );

    const refreshed = await loadLCodeAgentProfiles({
      storageRoot,
      workingDirectory,
      skipMigration: true,
    });
    assert.equal(refreshed.autoRoleDelegation, false);
    // 禁用 built-in devops 与 user:workspace:ui_designer（后者同时阻止回退内置 ui_designer）
    assert.equal(
      refreshed.profiles.some((p) => p.name === "devops"),
      false,
    );
    assert.equal(
      refreshed.profiles.some((p) => p.name === "ui_designer"),
      false,
    );
    // 用户自定义 product_manager 无损覆盖内置同名角色且不重复
    const pmMatches = refreshed.profiles.filter((p) => p.name === "product_manager");
    assert.equal(pmMatches.length, 1);
    assert.equal(pmMatches[0]?.source, "user");
    assert.equal(pmMatches[0]?.description, "自定义产品经理");
    // 内置 architect 读取到可选模型覆写
    const architect = refreshed.profiles.find((p) => p.name === "architect");
    assert.equal(architect?.modelSelection?.modelId, "gpt-5.4");

    // 3. 项目级只读角色保留严格收紧的 permissionMode: "plan"，同时剥离非 plan 的宽松模式
    await writeFile(
      join(workingDirectory, ".lcode", "agents", "ws_auditor.md"),
      [
        "---",
        "name: ws_auditor",
        "description: 项目只读审计",
        "permissionMode: plan",
        "---",
        "",
        "仅做只读检查。",
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      join(workingDirectory, ".lcode", "agents", "ws_escalate.md"),
      [
        "---",
        "name: ws_escalate",
        "description: 尝试声明 auto 模式",
        "permissionMode: auto",
        "---",
        "",
        "项目级不应保留 auto。",
      ].join("\n"),
      "utf8",
    );
    const withProjectModes = await loadLCodeAgentProfiles({
      storageRoot,
      workingDirectory,
      skipMigration: true,
    });
    assert.equal(
      withProjectModes.profiles.find((p) => p.name === "ws_auditor")?.permissionMode,
      "plan",
    );
    assert.equal(
      withProjectModes.profiles.find((p) => p.name === "ws_escalate")?.permissionMode,
      undefined,
    );

    // 4. normalizeAgentProfiles 同步应用并支持清除 10 个内置专业角色的模型覆写
    const overridden = normalizeAgentProfiles(withProjectModes.profiles, {
      builtInModelSelectionOverrides: {
        reviewer: { providerId: "anthropic", modelId: "claude-opus-4-6" },
      },
    });
    assert.equal(
      overridden.find((p) => p.name === "reviewer")?.modelSelection?.modelId,
      "claude-opus-4-6",
    );
    assert.equal(overridden.find((p) => p.name === "architect")?.modelSelection, undefined);

    // 5. agents-state.json 损坏时 readLatestSubagentModelOverrides 返回 undefined 以触发安全回退而非清空为空对象
    await writeFile(join(storageRoot, "v2", "agents-state.json"), "{corrupt json", "utf8");
    assert.equal(readLatestSubagentModelOverrides(storageRoot), undefined);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("project teams scope fresh and hot-loaded profiles by workspace identity", async (t) => {
  const storageRoot = await mkdtemp(join(tmpdir(), "team-profiles-"));
  t.after(() => rm(storageRoot, { recursive: true, force: true }));
  await mkdir(join(storageRoot, "v2"));
  const input = {
    workingDirectory: storageRoot,
    storageRoot,
    workspaceIdentity: "host-a",
    skipMigration: true,
  };
  const save = (ids: string[]) =>
    writeFile(
      join(storageRoot, "v2", "agents-state.json"),
      JSON.stringify({ projectRoleTeams: { "host-a": ids } }),
    );
  await save(["frontend", "backend"]);
  const loaded = await loadLCodeAgentProfiles(input);
  assert.equal(loaded.profiles.length, 6);
  assert.equal(
    (await loadLCodeAgentProfiles({ ...input, workspaceIdentity: "host-b" })).profiles.length,
    10,
  );
  await writeFile(join(storageRoot, "v2", "agents-state.json"), "{invalid");
  assert.equal((await loadLCodeAgentProfiles(input)).profiles.length, 0);
  const exclusiveState = {
    roleTeams: [
      { id: "normal", name: "Normal", roles: ["tester", "backend"] },
      { id: "private", name: "Private", exclusive: true, roles: ["tester", "database"] },
    ],
    projectRoleTeams: { "host-a": ["normal"] },
    projectExtraRoles: { "host-a": ["database"] },
    projectExclusiveRoles: { "host-a": ["database"] },
  };
  await writeFile(join(storageRoot, "v2", "agents-state.json"), JSON.stringify(exclusiveState));
  assert.deepEqual((await loadLCodeAgentProfiles(input)).profiles.map((p) => p.name).sort(), [
    "backend",
    "database",
  ]);
  const other = await loadLCodeAgentProfiles({ ...input, workspaceIdentity: "host-b" });
  assert.equal(other.profiles.length, 8);
  assert.ok(!other.profiles.some((p) => ["database", "tester"].includes(p.name)));
  await save(["missing"]);
  assert.equal((await loadLCodeAgentProfiles(input)).profiles.length, 0);
});

test("hot roster resolves model plans by identity and clears removed project overrides", async (t) => {
  const storageRoot = await mkdtemp(join(tmpdir(), "plan-profiles-"));
  t.after(() => rm(storageRoot, { recursive: true, force: true }));
  await mkdir(join(storageRoot, "v2"));
  const input = {
    storageRoot,
    workingDirectory: storageRoot,
    workspaceIdentity: "host-a",
    skipMigration: true,
  };
  const model = { providerId: "sample", modelId: "one" };
  const plans = ["global", "project"].map((id) => ({
    id,
    name: id,
    preference: "balanced",
    fast: model,
    balanced: model,
    deep: model,
  }));
  const save = (projects: Record<string, string>) =>
    writeFile(
      join(storageRoot, "v2", "agents-state.json"),
      JSON.stringify({ modelPlans: { plans, defaultId: "global", projects, inherit: {} } }),
    );
  await save({ "host-a": "project" });
  assert.equal((await loadLCodeAgentProfiles(input)).modelPlanPolicy?.plan?.id, "project");
  assert.equal(
    (await loadLCodeAgentProfiles({ ...input, workspaceIdentity: "host-b" })).modelPlanPolicy?.plan
      ?.id,
    undefined,
  );
  await save({});
  assert.equal((await loadLCodeAgentProfiles(input)).modelPlanPolicy?.plan?.id, undefined);
});

test("isolated file discovery checks direct, team and exclusive grants before parsing", async (t) => {
  const storageRoot = await mkdtemp(join(tmpdir(), "isolated-roster-"));
  t.after(() => rm(storageRoot, { recursive: true, force: true }));
  await mkdir(join(storageRoot, "agents"));
  await mkdir(join(storageRoot, "v2"));
  const file = join(storageRoot, "agents", "private_qa.isolated.md");
  const load = () =>
    loadLCodeAgentProfiles({ storageRoot, workingDirectory: storageRoot, workspaceIdentity: "a" });
  const save = (config: object) =>
    writeFile(join(storageRoot, "v2", "agents-state.json"), JSON.stringify(config));
  await writeFile(file, "invalid");
  assert.equal((await load()).diagnostics.length, 0);
  await writeFile(file, "---\nname: private_qa\ndescription: test\n---\nreview");
  assert.equal((await load()).profiles.length, 10);
  const projectExtraRoles = { a: ["private_qa", "tester"] };
  await save({ projectExtraRoles });
  assert.deepEqual((await load()).profiles.map((p) => p.name).sort(), ["private_qa", "tester"]);
  const team = { id: "qa", name: "QA", roles: ["private_qa", "backend"] };
  const selection = { roleTeams: [team], projectRoleTeams: { a: ["qa"] } };
  await save(selection);
  assert.equal((await load()).profiles.length, 2);
  const restricted = {
    ...selection,
    projectExtraRoles,
    roleTeams: [team, { id: "private", name: "Private", exclusive: true, roles: ["private_qa"] }],
  };
  await save(restricted);
  assert.deepEqual((await load()).profiles.map((p) => p.name).sort(), ["backend", "tester"]);
  await save({ ...restricted, projectExclusiveRoles: { a: ["private_qa"] } });
  assert.equal((await load()).profiles.length, 3);
  // 仅勾选项目专属（无团队、无单独角色）时只启用该项目专属角色，不混入全部 10 个默认普通角色
  await save({
    roleTeams: [{ id: "private", name: "Private", exclusive: true, roles: ["private_qa"] }],
    projectExclusiveRoles: { a: ["private_qa"] },
  });
  assert.deepEqual(
    (await load()).profiles.map((p) => p.name),
    ["private_qa"],
  );
  await save({});
  assert.equal((await load()).profiles.length, 10);
});

test("worktree checkout inherits origin project role bindings, isolated grants and model plan", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "worktree-role-policy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const storageRoot = join(root, "storage");
  const originProjectPath = join(root, "origin-repo");
  const worktreePath = join(root, "worktrees", "wt-feature");
  await mkdir(join(storageRoot, "agents"), { recursive: true });
  await mkdir(join(storageRoot, "v2"), { recursive: true });
  await mkdir(join(worktreePath, ".lcode", "agents"), { recursive: true });

  await writeFile(
    join(storageRoot, "agents", "origin_secret.isolated.md"),
    "---\nname: origin_secret\ndescription: Origin isolated role\n---\nRun isolated task.",
    "utf8",
  );
  await writeFile(
    join(worktreePath, ".lcode", "agents", "wt_helper.md"),
    "---\nname: wt_helper\ndescription: Branch helper\n---\nRun branch check.",
    "utf8",
  );
  await writeFile(
    join(storageRoot, "v2", "agents-state.json"),
    JSON.stringify({
      roleTeams: [
        { id: "origin-team", name: "Origin Team", roles: ["origin_secret", "wt_helper", "tester"] },
      ],
      projectRoleTeams: { [originProjectPath]: ["origin-team"] },
      modelPlans: {
        plans: [
          {
            id: "origin-plan",
            name: "Origin Plan",
            defaultModel: {
              providerId: "openai",
              modelId: "gpt-5.4",
              options: { reasoningLevel: "high", speed: "priority" },
            },
          },
        ],
        projects: { [originProjectPath]: "origin-plan" },
        inherit: {},
      },
    }),
    "utf8",
  );

  // 未传源项目绑定时，工作树路径不会命中源项目配置（隔离角色不可见、无模型方案）
  const withoutOrigin = await loadLCodeAgentProfiles({
    storageRoot,
    workingDirectory: worktreePath,
    skipMigration: true,
  });
  assert.equal(
    withoutOrigin.profiles.some((p) => p.name === "origin_secret"),
    false,
  );
  assert.equal(withoutOrigin.modelPlanPolicy?.plan, undefined);

  // 传入源项目 policyWorkspacePath 后，工作树完整继承源项目的角色团队、隔离授权及模型方案，且保留工作树内 .lcode/agents 发现
  const withOrigin = await loadLCodeAgentProfiles({
    storageRoot,
    workingDirectory: worktreePath,
    policyWorkspacePath: originProjectPath,
    skipMigration: true,
  });
  assert.deepEqual(
    withOrigin.profiles.map((p) => p.name).sort(),
    ["origin_secret", "tester", "wt_helper"],
  );
  assert.equal(withOrigin.modelPlanPolicy?.plan?.id, "origin-plan");
});
