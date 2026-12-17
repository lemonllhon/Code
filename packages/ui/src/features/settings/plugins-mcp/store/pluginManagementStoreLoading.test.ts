import assert from "node:assert/strict";
import test from "node:test";
import type { IPluginManagementService } from "@lcode/services";
import type { PluginManagementState } from "./pluginManagementStore.js";
import { loadInto } from "./pluginManagementStoreLoading.js";

test("loadInto skips duplicate listPlugins fallback retry on RUNTIME_MEMORY_BUDGET_EXCEEDED while preserving non-budget fallback", async () => {
  let state = {
    workspacePath: "/ws",
    workspaceIdentity: null,
    configScope: "user",
    loading: true,
    error: null,
    marketplaceAvailabilityKnown: true,
  } as unknown as PluginManagementState;
  const set = (partial: Partial<PluginManagementState>) => {
    state = { ...state, ...partial };
  };
  const get = () => state;

  let listCalls = 0;
  const budgetError = Object.assign(
    new Error(
      "Runtime memory budget is insufficient for auxiliary-agent. Close an unused workspace or retry after the current operation completes.",
    ),
    { code: "RUNTIME_MEMORY_BUDGET_EXCEEDED" },
  );
  const budgetService = {
    listPlugins: async () => {
      listCalls += 1;
      throw budgetError;
    },
    getPluginsOverview: async () => {
      throw budgetError;
    },
  } as unknown as IPluginManagementService;

  await loadInto(set, get, {
    workspacePath: "/ws",
    workspaceIdentity: null,
    configScope: "user",
    pluginService: budgetService,
  });
  assert.equal(listCalls, 1);
  assert.equal(state.loading, false);
  assert.equal(state.marketplaceAvailabilityKnown, false);
  assert.match(String(state.error), /Runtime memory budget is insufficient/);

  // 非预算类 overview 失败仍走 listPlugins 降级展示已安装插件
  let fallbackListCalls = 0;
  state = { ...state, loading: true, error: null };
  const partialFailureService = {
    listPlugins: async () => {
      fallbackListCalls += 1;
      return { plugins: [], diagnostics: [] };
    },
    getPluginsOverview: async () => {
      throw new Error("marketplace manifest read error");
    },
  } as unknown as IPluginManagementService;

  await loadInto(set, get, {
    workspacePath: "/ws",
    workspaceIdentity: null,
    configScope: "user",
    pluginService: partialFailureService,
  });
  assert.equal(fallbackListCalls, 2);
  assert.equal(state.loading, false);
  assert.equal(state.error, null);
  assert.equal(state.marketplaceAvailabilityKnown, false);
});
