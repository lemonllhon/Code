import assert from "node:assert/strict";
import test from "node:test";
import { LCODE_AGENT_PROVIDER, type AgentSummary } from "@lcode/shared";
import type { ISubagentsService } from "@lcode/services";
import {
  countActiveRolesByKey,
  getEnabledSpecialistRoles,
  getRoleActiveInstanceCount,
  isReadOnlyRoleAgent,
  mergeReorderedSubsetIntoOrder,
  reorderRoleNames,
  resolveRoleDisplayDescription,
  resolveRoleDisplayLabel,
  sortRolesWithActiveFirst,
} from "./roleTeamPanelModel.js";
import { buildConversationStatusPanelModel } from "./conversationStatusPanelModel.js";
import { formatCompactElapsedDuration } from "@/features/conversation/cards/backgroundTaskElapsedFormat.js";
import {
  getSubagentsContextKey,
  useSubagentsContextStore,
} from "@/features/settings/plugins-mcp/store/subagentsContextStore.js";
import { resolveSubagentsCategoryTabs } from "@/features/settings/plugins-mcp/subagentsCategoryTabs.js";
import {
  parseImportedRoleFile,
  serializeLCodeRoleBundle,
} from "@/features/settings/plugins-mcp/roleExportImportCodec.js";
import { roleTeamPanelEnUS, roleTeamPanelZhCN } from "@/shared/i18n/locales/roleTeamPanel.js";

function makeAgent(patch: Partial<AgentSummary> & Pick<AgentSummary, "id" | "name">): AgentSummary {
  return {
    description: `${patch.name} role`,
    systemPrompt: "prompt",
    path: `/agents/${patch.name}.md`,
    scope: "user",
    source: "user",
    enabled: true,
    ...patch,
  };
}

test("getEnabledSpecialistRoles excludes core built-ins and disabled roles, includes built-in specialists, and prefers workspace > user > built-in", () => {
  const roles = getEnabledSpecialistRoles([
    makeAgent({ id: "built-in:Explore", name: "Explore", scope: "built-in", source: "built-in" }),
    makeAgent({
      id: "built-in:general-purpose",
      name: "general-purpose",
      scope: "built-in",
      source: "built-in",
    }),
    makeAgent({
      id: "built-in:built-in:reviewer",
      name: "reviewer",
      scope: "built-in",
      source: "built-in",
      description: "built-in reviewer",
    }),
    makeAgent({ id: "user:user:reviewer", name: "reviewer", description: "user reviewer" }),
    makeAgent({
      id: "user:workspace:reviewer",
      name: "reviewer",
      scope: "workspace",
      description: "workspace reviewer",
    }),
    makeAgent({ id: "user:user:disabled_role", name: "disabled_role", enabled: false }),
    makeAgent({
      id: "built-in:built-in:architect",
      name: "architect",
      scope: "built-in",
      source: "built-in",
      description: "built-in architect",
    }),
  ]);

  assert.deepEqual(
    roles.map((item) => ({ name: item.name, scope: item.scope, description: item.description })),
    [
      { name: "reviewer", scope: "workspace", description: "workspace reviewer" },
      { name: "architect", scope: "built-in", description: "built-in architect" },
    ],
  );

  // 内置 10 角色按研发协作频次排序：产品/架构/设计/前端/后端/审查排在前 6 个，不再按英文首字母把审查与设计挤到折叠区
  const orderedBuiltIns = getEnabledSpecialistRoles(
    [
      "devops",
      "database",
      "tester",
      "reviewer",
      "backend",
      "frontend",
      "ui_designer",
      "architect",
      "product_manager",
      "researcher",
    ].map((name) =>
      makeAgent({
        id: `built-in:built-in:${name}`,
        name,
        scope: "built-in",
        source: "built-in",
      }),
    ),
  );
  assert.deepEqual(
    orderedBuiltIns.slice(0, 6).map((item) => item.name),
    ["product_manager", "architect", "ui_designer", "frontend", "backend", "reviewer"],
  );
});

test("isReadOnlyRoleAgent only labels enforced read-only roles", () => {
  assert.equal(isReadOnlyRoleAgent({ permissionMode: "plan" }), true);
  assert.equal(isReadOnlyRoleAgent({ name: "Explore", source: "built-in" }), true);
  assert.equal(isReadOnlyRoleAgent({ disallowedTools: ["Edit", "Write", "NotebookEdit"] }), false);
  assert.equal(isReadOnlyRoleAgent({ tools: ["Read", "Bash"] }), false);
  assert.equal(isReadOnlyRoleAgent({ tools: ["*"] }), false);
  assert.equal(isReadOnlyRoleAgent({}), false);
});

test("buildConversationStatusPanelModel replaces Todo with Roles and respects office mode", () => {
  const model = buildConversationStatusPanelModel({
    showRolesSection: true,
    autoRoleDelegation: false,
    roleAgents: [
      makeAgent({ id: "user:user:frontend", name: "frontend" }),
      makeAgent({ id: "user:user:backend", name: "backend" }),
    ],
    plan: {
      items: [{ id: "1", content: "duplicate todo", status: "inProgress" }],
      updatedAt: 1,
    },
  });

  assert.equal(model.hasContent, true);
  assert.deepEqual(model.roles, { enabledCount: 2, autoRoleDelegation: false });
  assert.equal("plan" in model, false);

  const officeModel = buildConversationStatusPanelModel({
    isOfficeMode: true,
    showRolesSection: true,
    roleAgents: [makeAgent({ id: "user:user:frontend", name: "frontend" })],
  });
  assert.equal(officeModel.roles, null);
  assert.equal(officeModel.hasContent, false);
});

test("useSubagentsContextStore isolates host buckets on setAutoRoleDelegation rollback and refreshes all local buckets", async () => {
  const localKeyA = getSubagentsContextKey("/ws/a", LCODE_AGENT_PROVIDER);
  const localKeyB = getSubagentsContextKey("/ws/b", LCODE_AGENT_PROVIDER);
  const remoteKey = getSubagentsContextKey("/srv/c", LCODE_AGENT_PROVIDER, "ssh:host:/srv/c");

  useSubagentsContextStore.setState({
    contexts: {
      [localKeyA]: {
        workspacePath: "/ws/a",
        workspaceIdentity: null,
        provider: LCODE_AGENT_PROVIDER,
        agents: [],
        autoRoleDelegation: true,
        capability: { userScopeAvailable: true },
        loading: false,
        loaded: true,
        error: null,
      },
      [localKeyB]: {
        workspacePath: "/ws/b",
        workspaceIdentity: null,
        provider: LCODE_AGENT_PROVIDER,
        agents: [],
        autoRoleDelegation: true,
        capability: { userScopeAvailable: true },
        loading: false,
        loaded: true,
        error: null,
      },
      [remoteKey]: {
        workspacePath: "/srv/c",
        workspaceIdentity: "ssh:host:/srv/c",
        provider: LCODE_AGENT_PROVIDER,
        agents: [],
        autoRoleDelegation: false,
        capability: { userScopeAvailable: false },
        loading: false,
        loaded: true,
        error: null,
      },
    },
  });

  const refreshedPaths: string[] = [];
  const failingService: ISubagentsService = {
    async list(params) {
      refreshedPaths.push(params.workspacePath);
      return {
        agents: [makeAgent({ id: "built-in:built-in:reviewer", name: "reviewer" })],
        userAgents: [],
        pluginAgents: [],
        autoRoleDelegation: true,
        capability: { userScopeAvailable: true },
      };
    },
    async mutateRoleTeam() {},
    async mutateModelPlan() {},
    async setEnabled() {},
    async setBuiltInModelOverride() {},
    async setPluginAgentModelOverride() {},
    async setWorkflowRoleModelOverride() {},
    async setAutoRoleDelegation() {
      // 断言失败前乐观更新仅作用于本地桶，绝不污染远端桶
      const mid = useSubagentsContextStore.getState().contexts;
      assert.equal(mid[localKeyA]?.autoRoleDelegation, false);
      assert.equal(mid[localKeyB]?.autoRoleDelegation, false);
      assert.equal(mid[remoteKey]?.autoRoleDelegation, false);
      throw new Error("disk error");
    },
    async importRoles() {
      return { imported: [], skipped: [], failed: [] };
    },
    async createAgent() {
      return { agent: makeAgent({ id: "user:user:stub", name: "stub" }) };
    },
    async updateAgent() {
      return { agent: makeAgent({ id: "user:user:stub", name: "stub" }) };
    },
    async deleteAgent() {},
  };

  await assert.rejects(
    () =>
      useSubagentsContextStore
        .getState()
        .setAutoRoleDelegation("/ws/a", LCODE_AGENT_PROVIDER, false, failingService),
    /disk error/u,
  );
  // 失败后全部受影响的本地桶均完整回滚
  const afterRollback = useSubagentsContextStore.getState().contexts;
  assert.equal(afterRollback[localKeyA]?.autoRoleDelegation, true);
  assert.equal(afterRollback[localKeyB]?.autoRoleDelegation, true);
  assert.equal(afterRollback[remoteKey]?.autoRoleDelegation, false);

  // refreshAllLocal 仅刷新本地桶，跳过远端桶
  await useSubagentsContextStore.getState().refreshAllLocal(failingService);
  assert.deepEqual(refreshedPaths.sort(), ["/ws/a", "/ws/b"]);
  useSubagentsContextStore.setState({ contexts: {} });
});

test("resolveSubagentsCategoryTabs defaults to builtIn when custom=0 and includes workflow tab in user scope", () => {
  const userEmptyCustom = resolveSubagentsCategoryTabs({
    activeScope: "user",
    builtInCount: 12,
    customCount: 0,
    pluginCount: 0,
    workflowRoleCount: 5,
    selectedTab: null,
  });
  assert.equal(userEmptyCustom.activeTab, "builtIn");
  assert.deepEqual(
    userEmptyCustom.tabs.map((tab) => tab.id),
    ["builtIn", "custom", "workflow"],
  );

  const userWithCustom = resolveSubagentsCategoryTabs({
    activeScope: "user",
    builtInCount: 12,
    customCount: 2,
    pluginCount: 1,
    workflowRoleCount: 5,
    selectedTab: null,
  });
  assert.equal(userWithCustom.activeTab, "custom");
  assert.deepEqual(
    userWithCustom.tabs.map((tab) => tab.id),
    ["builtIn", "custom", "plugin", "workflow"],
  );

  const wsView = resolveSubagentsCategoryTabs({
    activeScope: "workspace",
    builtInCount: 0,
    customCount: 0,
    pluginCount: 0,
    workflowRoleCount: 5,
    selectedTab: "workflow",
  });
  assert.equal(wsView.activeTab, "custom");
  assert.deepEqual(
    wsView.tabs.map((tab) => tab.id),
    ["custom"],
  );
});

test("roleExportImportCodec round-trips LCode JSON bundles and Markdown role files cleanly", () => {
  const exportedJson = serializeLCodeRoleBundle([
    makeAgent({
      id: "built-in:Explore",
      name: "Explore",
      scope: "built-in",
      source: "built-in",
    }),
    makeAgent({
      id: "built-in:built-in:reviewer",
      name: "reviewer",
      scope: "built-in",
      source: "built-in",
      color: "orange",
      description: "代码审查专家",
      systemPrompt: "按严重度输出审查结论。",
      disallowedTools: ["Edit", "Write", "NotebookEdit"],
    }),
  ]);

  const isolatedJson = serializeLCodeRoleBundle([
    makeAgent({ id: "user:user:isolated_qa", name: "isolated_qa", isolated: true }),
  ]);
  assert.equal(parseImportedRoleFile("roles.json", isolatedJson).roles[0]?.isolated, true);
  const parsedJson = parseImportedRoleFile("lcode-roles-user.json", exportedJson);
  assert.equal(parsedJson.error, undefined);
  assert.equal(parsedJson.roles.length, 1);
  assert.equal(parsedJson.roles[0]?.name, "reviewer");
  assert.deepEqual(parsedJson.roles[0]?.disallowedTools, ["Edit", "Write", "NotebookEdit"]);

  const md = [
    "---",
    'name: "perf_specialist"',
    'description: "性能优化专家"',
    'color: "green"',
    "disallowedTools:",
    "  - Edit",
    "  - Write",
    "---",
    "",
    "先建基线再优化。",
  ].join("\n");
  assert.equal(parseImportedRoleFile("perf_specialist.isolated.md", md).roles[0]?.isolated, true);
  const parsedMd = parseImportedRoleFile("perf_specialist.md", md);
  assert.equal(parsedMd.error, undefined);
  assert.equal(parsedMd.roles.length, 1);
  assert.equal(parsedMd.roles[0]?.name, "perf_specialist");
  assert.deepEqual(parsedMd.roles[0]?.disallowedTools, ["Edit", "Write"]);

  assert.equal(roleTeamPanelZhCN["settings.subagents.form.model.default"], "继承默认");
  assert.equal(roleTeamPanelEnUS["settings.subagents.form.model.default"], "Inherit default");
  assert.equal(roleTeamPanelZhCN["settings.subagents.createRoleAction"], "新建角色");
  assert.equal(roleTeamPanelZhCN["chat.statusPanel.roleActive"], "运行中");
  assert.equal(roleTeamPanelEnUS["chat.statusPanel.roleActive"], "Active");
});

test("roleTeamPanelModel tracks active running roles, pins them first, and applies mouse drag reorder", () => {
  const agents = [
    "product_manager",
    "architect",
    "ui_designer",
    "frontend",
    "backend",
    "reviewer",
    "tester",
    "database",
    "researcher",
    "devops",
  ].map((name) =>
    makeAgent({
      id: `built-in:built-in:${name}`,
      name,
      scope: "built-in",
      source: "built-in",
    }),
  );

  // 1. 活跃角色统计不区分大小写，并把排在第 7 位的 tester 与 reviewer 稳定置顶
  const activeCounts = countActiveRolesByKey([
    { subagentType: "Reviewer" },
    { subagentType: "tester" },
    { subagentType: "reviewer" },
  ]);
  assert.equal(activeCounts.get("reviewer"), 2);
  assert.equal(activeCounts.get("tester"), 1);

  const defaultOrdered = getEnabledSpecialistRoles(agents);
  const pinnedActive = sortRolesWithActiveFirst(defaultOrdered, activeCounts);
  assert.deepEqual(
    pinnedActive.slice(0, 3).map((item) => item.name),
    ["reviewer", "tester", "product_manager"],
  );

  // 2. 拖拽重排把 devops 挪到首位后，getEnabledSpecialistRoles 严格按自定义顺序摆放
  const draggedOrder = reorderRoleNames(
    defaultOrdered.map((item) => item.name),
    "devops",
    "product_manager",
  );
  assert.equal(draggedOrder[0], "devops");
  assert.equal(draggedOrder[1], "product_manager");

  const afterDrag = getEnabledSpecialistRoles(agents, draggedOrder);
  assert.deepEqual(
    afterDrag.slice(0, 3).map((item) => item.name),
    ["devops", "product_manager", "architect"],
  );

  // 3. 展示名与内置描述按语言本地化（en-US 不混出中文内置描述）
  assert.equal(resolveRoleDisplayLabel("reviewer", "zh-CN"), "代码审查专家");
  assert.equal(resolveRoleDisplayLabel("tester", "en-US"), "Tester");
  assert.equal(resolveRoleDisplayLabel("custom_ninja", "zh-CN"), "custom_ninja");
  const builtInReviewer = agents.find((item) => item.name === "reviewer")!;
  assert.match(resolveRoleDisplayDescription(builtInReviewer, "en-US"), /Code review/i);
  assert.match(resolveRoleDisplayDescription(builtInReviewer, "zh-CN"), /代码审查/);
});

test("plugin alias dedupe, subset reorder merge, comma-separated Markdown import, and host-authority store recovery", async () => {
  // 1. 插件合成别名条目不生成双卡片，且活跃计数同时匹配 canonical 与 bare 名称
  const deduped = getEnabledSpecialistRoles([
    makeAgent({
      id: "plugin:acme@official:auditor",
      name: "acme:auditor",
      source: "plugin",
      scope: "user",
    }),
    makeAgent({
      id: "plugin:plugin:acme@official:auditor:alias:auditor",
      name: "auditor",
      source: "plugin",
      scope: "user",
    }),
  ]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0]?.name, "acme:auditor");
  const pluginActive = countActiveRolesByKey([{ subagentType: "auditor" }]);
  assert.equal(getRoleActiveInstanceCount(deduped[0]!, pluginActive), 1);

  // 2. 子集拖拽合并不抹除已禁用或其他工作区的自定义角色排位
  const merged = mergeReorderedSubsetIntoOrder(
    ["ws_a_only", "frontend", "disabled_role", "backend", "reviewer"],
    ["frontend", "backend", "reviewer"],
    "reviewer",
    "frontend",
  );
  assert.deepEqual(merged, ["ws_a_only", "reviewer", "disabled_role", "frontend", "backend"]);

  // 3. Markdown 导入支持逗号分隔 disallowedTools、括号感知内联列表、行内注释与 mcpServers
  const richMd = [
    "---",
    'name: "sec_auditor"',
    'description: "Safe \\"audit\\" \\\\ mode" # comment',
    "color: orange # team color",
    "permissionMode: plan # read-only",
    "disallowedTools: Edit, Write, NotebookEdit, ApplyPatch",
    "tools: [Read, Bash(git status, git diff)]",
    "mcpServers: docs, github",
    "---",
    "",
    "Audit only.",
  ].join("\n");
  const parsed = parseImportedRoleFile("sec_auditor.md", richMd);
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.roles[0]?.description, 'Safe "audit" \\ mode');
  assert.equal(parsed.roles[0]?.color, "orange");
  assert.equal(parsed.roles[0]?.permissionMode, "plan");
  assert.deepEqual(parsed.roles[0]?.disallowedTools, [
    "Edit",
    "Write",
    "NotebookEdit",
    "ApplyPatch",
  ]);
  assert.deepEqual(parsed.roles[0]?.tools, ["Read", "Bash(git status, git diff)"]);
  assert.deepEqual(parsed.roles[0]?.mcpServers, ["docs", "github"]);

  // 4. subagentsContextStore 首次失败后可重试恢复，并按远端宿主机权威（不含路径）同步同主机多个工作区
  useSubagentsContextStore.setState({ contexts: {} });
  let shouldFail = true;
  let remoteDelegation = true;
  const remoteService = {
    list: async () => {
      if (shouldFail) throw new Error("transient disconnect");
      return {
        agents: [makeAgent({ id: "built-in:built-in:reviewer", name: "reviewer" })],
        userAgents: [],
        pluginAgents: [],
        autoRoleDelegation: remoteDelegation,
        capability: { userScopeAvailable: true },
        diagnostics: [],
      };
    },
    setAutoRoleDelegation: async ({ enabled }: { enabled: boolean }) => {
      remoteDelegation = enabled;
    },
  } as unknown as ISubagentsService;

  const idA = "remote:ssh:dev.example:22:alice:/repo-a";
  const idB = "remote:ssh:dev.example:22:alice:/repo-b";
  await useSubagentsContextStore
    .getState()
    .initialize("/repo-a", LCODE_AGENT_PROVIDER, remoteService, idA);
  const keyA = getSubagentsContextKey("/repo-a", LCODE_AGENT_PROVIDER, idA);
  const keyB = getSubagentsContextKey("/repo-b", LCODE_AGENT_PROVIDER, idB);
  assert.equal(useSubagentsContextStore.getState().contexts[keyA]?.loaded, false);

  shouldFail = false;
  await useSubagentsContextStore
    .getState()
    .initialize("/repo-a", LCODE_AGENT_PROVIDER, remoteService, idA);
  await useSubagentsContextStore
    .getState()
    .initialize("/repo-b", LCODE_AGENT_PROVIDER, remoteService, idB);
  assert.equal(useSubagentsContextStore.getState().contexts[keyA]?.loaded, true);
  assert.equal(useSubagentsContextStore.getState().contexts[keyB]?.loaded, true);

  await useSubagentsContextStore
    .getState()
    .setAutoRoleDelegation("/repo-a", LCODE_AGENT_PROVIDER, false, remoteService, idA);
  assert.equal(useSubagentsContextStore.getState().contexts[keyA]?.autoRoleDelegation, false);
  assert.equal(useSubagentsContextStore.getState().contexts[keyB]?.autoRoleDelegation, false);
});

test("formatCompactElapsedDuration omits verbose prefix, keeps at most two units, and adapts spacing by locale", () => {
  const zhMessages: Record<string, string> = {
    "chat.summaryPanel.duration.hours": "小时",
    "chat.summaryPanel.duration.minutes": "分",
    "chat.summaryPanel.duration.seconds": "秒",
  };
  const enMessages: Record<string, string> = {
    "chat.summaryPanel.duration.hours": "h",
    "chat.summaryPanel.duration.minutes": "m",
    "chat.summaryPanel.duration.seconds": "s",
  };
  const zhFormat = ({ id }: { id: string }) => zhMessages[id] ?? id;
  const enFormat = ({ id }: { id: string }) => enMessages[id] ?? id;

  assert.equal(formatCompactElapsedDuration(0, zhFormat, "zh-CN"), "1秒");
  assert.equal(formatCompactElapsedDuration(25_000, zhFormat, "zh-CN"), "25秒");
  assert.equal(formatCompactElapsedDuration(60_000, zhFormat, "zh-CN"), "1分");
  assert.equal(formatCompactElapsedDuration(85_000, zhFormat, "zh-CN"), "1分25秒");
  assert.equal(formatCompactElapsedDuration(3_725_000, zhFormat, "zh-CN"), "1小时2分");

  assert.equal(formatCompactElapsedDuration(0, enFormat, "en-US"), "1s");
  assert.equal(formatCompactElapsedDuration(25_000, enFormat, "en-US"), "25s");
  assert.equal(formatCompactElapsedDuration(85_000, enFormat, "en-US"), "1m 25s");
  assert.equal(formatCompactElapsedDuration(3_725_000, enFormat, "en-US"), "1h 2m");
});
