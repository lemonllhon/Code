import assert from "node:assert/strict";
import test from "node:test";
import { LCODE_AGENT_PROVIDER, type AgentSummary } from "@lcode/shared";
import type { ISubagentsService } from "@lcode/services";
import {
  countActiveRolesByKey,
  getEnabledSpecialistRoles,
  isReadOnlyRoleAgent,
  reorderRoleNames,
  resolveRoleDisplayLabel,
  sortRolesWithActiveFirst,
} from "./roleTeamPanelModel.js";
import { buildConversationStatusPanelModel } from "./conversationStatusPanelModel.js";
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

test("isReadOnlyRoleAgent detects write tool disallowlist and explicit read-only tool sets", () => {
  assert.equal(isReadOnlyRoleAgent({ disallowedTools: ["Edit", "Write", "NotebookEdit"] }), true);
  assert.equal(isReadOnlyRoleAgent({ tools: ["Read", "Grep", "Glob"] }), true);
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

  // 3. 展示名按语言本地化
  assert.equal(resolveRoleDisplayLabel("reviewer", "zh-CN"), "代码审查专家");
  assert.equal(resolveRoleDisplayLabel("tester", "en-US"), "Tester");
  assert.equal(resolveRoleDisplayLabel("custom_ninja", "zh-CN"), "custom_ninja");
});
