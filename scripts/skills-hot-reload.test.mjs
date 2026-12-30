import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createConfig } from "../apps/lcode-cli/packages/adapters/src/config/index.ts";
import { createNodeSkillAdapter } from "../apps/lcode-cli/packages/adapters/src/skills/index.ts";
import { skillCategoryAssignmentKey } from "../packages/shared/src/node.ts";
import { createInMemorySessionEventStore } from "../apps/lcode-cli/packages/adapters/src/storage/index.ts";
import { createAppSkillPort } from "../apps/lcode-cli/packages/bootstrap/src/app/app-skills.ts";
import { getSkillReferenceCatalog } from "../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/skill-reference-catalog.ts";
import {
  createRootTraceContext,
  createSessionId,
} from "../apps/lcode-cli/packages/contracts/src/index.ts";
import { AgentRuntime } from "../apps/lcode-cli/packages/core/src/runtime/agent-runtime.ts";
import { skillToolEntry } from "../apps/lcode-cli/packages/core/src/tool/handlers/skill.ts";
import { resolveSkillWatchTargets } from "../packages/services/src/domains/extensions/skills/skillWatchPaths.ts";

test("resident AgentRuntime hot-reloads newly created skills and mode changes while keeping unchanged prefix stable", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-skill-hot-reload-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const workspacePath = join(directory, "workspace");
  const userConfigPath = join(directory, "config.json");
  const initialDir = join(workspacePath, ".lcode", "skills", "initial-skill");
  await mkdir(initialDir, { recursive: true });
  await writeFile(
    join(initialDir, "SKILL.md"),
    "---\nname: initial-skill\ndescription: Initial workspace skill\n---\nInitial body",
  );
  await writeFile(userConfigPath, JSON.stringify({ skills: { enabled: true } }));

  const env = { LCODE_DATA_BASE_DIR: directory };
  const options = {
    env,
    pluginStorageRoot: join(directory, "plugins"),
    userConfigPath,
    skipUserConfig: false,
    runtimeConfig: { workingDirectory: workspacePath },
  };
  const configResult = createConfig({
    env,
    workingDirectory: workspacePath,
    userConfigPath,
  });
  const skillPort = createAppSkillPort({
    options,
    configResult,
    pluginOutcome: { plugins: [], hooks: [], mcpServers: {}, skillRoots: [], diagnostics: [] },
    runtimeConfig: { workingDirectory: workspacePath },
  });
  assert.ok(skillPort);

  let modelTurnCount = 0;
  const observedMessagesByTurn = [];
  const model = {
    providerId: "fixture",
    modelId: "fixture-model",
    options: {},
    optionSpecs: { maxOutputTokens: { max: 4096 }, reasoningLevel: { values: [] } },
    properties: {
      contextWindow: 128000,
      inputFormat: { supportsText: true },
      outputFormat: { supportsText: true },
      supportsToolCall: true,
      supportsMidConversationSystem: true,
    },
    async generateText(request) {
      modelTurnCount += 1;
      observedMessagesByTurn.push(
        request.messages.map((message) => ({
          role: message.role,
          content: message.content,
        })),
      );
      return {
        text: `turn-${modelTurnCount}`,
        finishReason: "stop",
        toolCalls: [],
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      };
    },
  };
  const runtime = new AgentRuntime(
    createSessionId("hot-reload-session"),
    {
      workingDirectory: workspacePath,
      modelSelection: { providerId: "fixture", modelId: "fixture-model" },
      compact: { enabled: false },
      memory: { enabled: false },
      mcp: { enabled: false },
      subagents: { enabled: false },
      titleGeneration: { enabled: false },
      modelStreaming: "off",
    },
    {
      eventStore: createInMemorySessionEventStore(),
      skillPort,
      modelFactory: () => model,
    },
  );
  t.after(() => runtime.closeBrowserSession());

  // Turn 1：初始化会话上下文，此时工作区只有 initial-skill
  await runtime.executeTurn("hello turn 1");
  assert.equal(observedMessagesByTurn.length, 1);
  const turn1Messages = observedMessagesByTurn[0];
  const turn1Serialized = JSON.stringify(turn1Messages);
  assert.match(turn1Serialized, /initial-skill: Initial workspace skill/);
  assert.doesNotMatch(turn1Serialized, /hot-created/);

  // Turn 2（磁盘无变化）：验证历史前缀消息字节 100% 一致，不破坏上游 KV-Cache
  await runtime.executeTurn("hello turn 2");
  const turn2Messages = observedMessagesByTurn[1];
  assert.deepEqual(turn2Messages.slice(0, turn1Messages.length), turn1Messages);

  // 会话存活期间新建技能（模拟 $skill-creator 或外部新建 .lcode/skills/hot-created/SKILL.md）
  const hotSkillDir = join(workspacePath, ".lcode", "skills", "hot-created");
  const hotSkillPath = join(hotSkillDir, "SKILL.md");
  await mkdir(hotSkillDir, { recursive: true });
  await writeFile(
    hotSkillPath,
    "---\nname: hot-created\ndescription: Newly created hot skill\n---\nHot skill instructions",
  );

  // 无需重启或新建会话：Composer 查询同一 sessionId 的 referenceCatalog 立即可见新技能
  const liveCatalog = await getSkillReferenceCatalog(
    {
      sessions: new Map([
        [
          "hot-reload-session",
          { app: { getSkillCatalog: () => runtime.getSkillCatalog(createRootTraceContext()) } },
        ],
      ]),
      deps: {},
    },
    {
      workspace: { workspacePath, workspaceKey: workspacePath },
      sessionId: "hot-reload-session",
    },
  );
  const projectSkillNames = liveCatalog.skills
    .filter((item) => item.scope === "workspace")
    .map((item) => item.name)
    .sort();
  assert.deepEqual(projectSkillNames, ["hot-created", "initial-skill"]);

  // Turn 3：同一会话下一轮推理自动注入新技能，且 Skill 工具可直接加载正文
  await runtime.executeTurn("use the new skill");
  const turn3Serialized = JSON.stringify(observedMessagesByTurn[2]);
  assert.match(turn3Serialized, /hot-created: Newly created hot skill/);
  const loadedBody = await skillToolEntry.handler(
    { skill: "hot-created" },
    { workingDirectory: workspacePath, skillPort },
  );
  assert.match(loadedBody, /Hot skill instructions/);

  // 会话仍在运行时切换仅手动、按需和停用，目录策略与默认提示词应同步变化。
  await writeFile(
    userConfigPath,
    JSON.stringify({
      skills: {
        enabled: true,
        [hotSkillPath.replaceAll("\\", "/")]: { mode: "manual" },
      },
    }),
  );
  const manualCatalog = await runtime.getSkillCatalog(createRootTraceContext());
  assert.equal(
    manualCatalog.skills.find((item) => item.name === "hot-created")?.policy
      ?.allowImplicitInvocation,
    false,
  );
  await runtime.executeTurn("turn after manual mode");
  const turn4Serialized = JSON.stringify(observedMessagesByTurn[3]);
  assert.doesNotMatch(turn4Serialized, /hot-created/);
  assert.match(
    await skillToolEntry.handler(
      { skill: "hot-created" },
      { workingDirectory: workspacePath, skillPort },
    ),
    /Hot skill instructions/,
  );

  await writeFile(
    userConfigPath,
    JSON.stringify({
      skills: {
        enabled: true,
        [hotSkillPath.replaceAll("\\", "/")]: { mode: "disabled" },
      },
    }),
  );
  const disabledCatalog = await runtime.getSkillCatalog(createRootTraceContext());
  assert.equal(
    disabledCatalog.skills.some((item) => item.name === "hot-created"),
    false,
  );
  await assert.rejects(
    skillToolEntry.handler(
      { skill: "hot-created" },
      { workingDirectory: workspacePath, skillPort },
    ),
    /Skill not found/,
  );

  for (const mode of ["on-demand", "manual", "on-demand"]) {
    await writeFile(userConfigPath, JSON.stringify({ skills: { [hotSkillPath]: { mode } } }));
    const current = await runtime.getSkillCatalog(createRootTraceContext());
    const policy = current.skills.find((item) => item.name === "hot-created")?.policy;
    assert.equal(policy?.allowImplicitInvocation, false);
    assert.equal(policy?.onDemand === true, mode === "on-demand");
    const loaded = await skillPort.loadSkill({
      name: "hot-created",
      workingDirectory: workspacePath,
    });
    assert.equal(loaded.content, "Hot skill instructions");
    assert.deepEqual(loaded.metadata.policy, policy);
    await runtime.executeTurn("hello again");
    assert.doesNotMatch(JSON.stringify(observedMessagesByTurn.at(-1)), /hot-created/);
  }

  // 同路径上游升级新增仅手动声明，显式 auto 和无配置之间切换必须使驻留目录同步更新。
  await writeFile(
    hotSkillPath,
    "---\nname: hot-created\ndescription: upgraded\ndisable-model-invocation: true\n---\nUpdated body",
  );
  for (const [override, implicit] of [
    [undefined, false],
    [{ mode: "auto" }, true],
    [undefined, false],
    [{ enable: true }, true],
  ]) {
    await writeFile(userConfigPath, JSON.stringify({ skills: { [hotSkillPath]: override } }));
    const current = await runtime.getSkillCatalog(createRootTraceContext());
    assert.equal(
      current.skills.find((skill) => skill.name === "hot-created").policy.allowImplicitInvocation,
      implicit,
    );
    await runtime.executeTurn("check current catalog");
    assert.equal(
      JSON.stringify(observedMessagesByTurn.at(-1)).includes("hot-created: upgraded"),
      implicit,
    );
  }
  await writeFile(userConfigPath, "{}");
  await writeFile(hotSkillPath, "---\nname: hot-created\ndescription: revised\n---\nUpdated body");
  await runtime.executeTurn("check revised catalog");
  assert.match(JSON.stringify(observedMessagesByTurn.at(-1)), /hot-created: revised/);
});

test("overlapping project and profile skill roots retain the Host workspace category", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-shared-skill-root-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const home = join(directory, "profile");
  const alias = join(directory, "alias");
  const relative = join(".lcode", "skills", "demo");
  const cli = join(home, ".lcode", "cli");
  await mkdir(join(home, relative), { recursive: true });
  await mkdir(cli);
  await writeFile(
    join(home, relative, "SKILL.md"),
    "---\nname: demo\ndescription: Demo\nlcode-usage-mode: on-demand\n---\nbody",
  );
  await symlink(home, alias, process.platform === "win32" ? "junction" : "dir");
  const adapter = createNodeSkillAdapter({ homeDirectory: home });
  for (const workspacePath of [home, alias]) {
    const path = join(workspacePath, relative, "SKILL.md");
    const key = skillCategoryAssignmentKey(
      { workspacePath },
      { path, scope: "workspace", name: "demo" },
    );
    await writeFile(
      join(cli, "skill-categories.json"),
      JSON.stringify({ revision: 1, custom: [], assignments: { [key]: "planning" } }),
    );
    const result = await adapter.discoverSkills({
      workingDirectory: workspacePath,
      includeSearchCategories: true,
    });
    assert.equal(result.totalDiscovered, 1);
    assert.equal(result.skills[0].scope, "project");
    assert.deepEqual(result.skills[0].searchCategories, ["规划与协作", "Planning & collaboration"]);
  }
});

test("resolveSkillWatchTargets falls back to existing parent before first skill creation and upgrades across platforms", async (t) => {
  const workspacePath = await mkdtemp(join(tmpdir(), "lcode-skill-watch-"));
  t.after(() => rm(workspacePath, { recursive: true, force: true }));
  const lcodeSkillsRoot = join(workspacePath, ".lcode", "skills");

  // 首次创建技能前 .lcode/skills 尚不存在：非递归监听工作区根目录
  const beforeCreate = await resolveSkillWatchTargets({
    skillRootPaths: [lcodeSkillsRoot],
    discoveredSkills: [],
    platform: "win32",
  });
  assert.deepEqual(beforeCreate, [{ path: workspacePath, recursive: false }]);

  // 创建首个技能目录后：Windows/macOS 自动升级到技能根递归监听，Linux 监听根与技能子目录
  const firstSkillDir = join(lcodeSkillsRoot, "first-skill");
  const firstSkillPath = join(firstSkillDir, "SKILL.md");
  await mkdir(firstSkillDir, { recursive: true });
  await writeFile(firstSkillPath, "---\nname: first-skill\ndescription: first\n---\nbody");

  const discovered = [
    {
      id: "glm:workspace:first-skill",
      name: "first-skill",
      description: "first",
      body: "body",
      path: firstSkillPath,
      sourcePath: firstSkillPath,
      scope: "workspace",
      enabled: true,
    },
  ];
  const winTargets = await resolveSkillWatchTargets({
    skillRootPaths: [lcodeSkillsRoot],
    discoveredSkills: discovered,
    platform: "win32",
  });
  assert.deepEqual(winTargets, [{ path: lcodeSkillsRoot, recursive: true }]);

  const linuxTargets = await resolveSkillWatchTargets({
    skillRootPaths: [lcodeSkillsRoot],
    discoveredSkills: discovered,
    platform: "linux",
  });
  assert.deepEqual(linuxTargets, [
    { path: lcodeSkillsRoot, recursive: false },
    { path: firstSkillDir, recursive: false },
  ]);
});
