import assert from "node:assert/strict";
import test from "node:test";
import { appSettingsSchema, buildRemoteWorkspaceIdentity } from "@lcode/shared";
import type { IServiceAccessor } from "@lcode/services";
import { createTabStore, isWorkspaceTab } from "@/features/app-shell/store/tabStore.js";
import { resolveWorkspacePurposeForTab } from "@/features/app-shell/layout/workspaceRpcTarget.js";
import { useLCodeSessionStore } from "@/features/conversation/store/lcodeSessionStore.js";
import { restoreRemoteBrowserNavigation } from "./remoteBrowserNavigationRestore.js";
import { buildRemoteWorkspacePersistPatch } from "@/features/app-shell/bootstrap/remoteWorkspaceSessionPersistence.js";

const settings = appSettingsSchema.parse({
  localProjects: [
    { id: "project-b", name: "B", primaryFolderPath: "/b", sourceFolderPaths: ["/b"] },
  ],
  lastWorkspaceSession: [
    { kind: "local", workspacePath: "/a" },
    { kind: "local", workspacePath: "/b", localProjectId: "project-b" },
  ],
  lastActiveTabIndex: 0,
});
function host(taskExists = true) {
  return {
    fileService: {
      stat: async () => ({ type: "directory" }),
      ensureConversationWorkspace: async () => ({ path: "/default" }),
    },
    lcodeTaskService: { getTaskMeta: async () => (taskExists ? { taskId: "b2" } : null) },
  } as unknown as IServiceAccessor;
}
const target = { workspacePath: "/b", localProjectId: "project-b", taskId: "b2" };

test("desktop tab persistence and browser replay keep independent combinations on the same workspace", async () => {
  const first = "project-combination:first";
  const second = "project-combination:second";
  const main = settings.localProjects[0]!;
  const desktop = createTabStore(null);
  for (const localProjectId of [main.id, first, second])
    desktop.getState().addTab(main.primaryFolderPath, { localProjectId });
  assert.equal(desktop.getState().tabs.length, 3);
  assert.equal(
    desktop.getState().activateTabByPath(main.primaryFolderPath, { localProjectId: first }),
    true,
  );
  const persisted = appSettingsSchema.parse({
    ...settings,
    ...buildRemoteWorkspacePersistPatch(desktop.getState(), []),
    projectDefinitions: {
      version: 1,
      projects: [main, ...[first, second].map((id) => ({ ...main, id, baseProjectId: main.id }))],
    },
  });
  assert.equal(persisted.lastActiveTabIndex, 1);
  const browser = createTabStore(null);
  await restoreRemoteBrowserNavigation({
    settings: persisted,
    target: { ...target, localProjectId: first },
    services: host(),
    tabStoreApi: browser,
  });
  const restored = browser.getState();
  const tabs = restored.tabs.filter(isWorkspaceTab);
  assert.deepEqual(
    tabs.map((tab) => tab.localProjectId),
    [second, first, main.id],
  );
  assert.equal(tabs.find((tab) => tab.id === restored.activeTabId)?.localProjectId, first);
});

test("activateTabByPath and resolveWorkspacePurposeForTab isolate local tabs from same-path remote tabs", () => {
  const store = createTabStore(null);
  const sharedPath = "/shared/workspace";
  const remoteIdentity = buildRemoteWorkspaceIdentity(sharedPath, {
    kind: "ssh",
    host: "dev.example.invalid",
    username: "alice",
    port: 22,
  });
  const localTabId = store.getState().addTab(sharedPath, {
    workspacePurpose: "conversation",
  });
  const remoteTabId = store.getState().addTab(sharedPath, {
    workspaceIdentity: remoteIdentity,
    remoteSessionId: "remote-sess-1",
    workspacePurpose: "project",
  });
  // addTab prepends new tabs, so the remote tab sits before the local tab.
  assert.equal(store.getState().activeTabId, remoteTabId);
  assert.equal(store.getState().activateTabByPath(sharedPath), true);
  assert.equal(store.getState().activeTabId, localTabId);
  assert.equal(
    store.getState().activateTabByPath(sharedPath, { workspaceIdentity: remoteIdentity }),
    true,
  );
  assert.equal(store.getState().activeTabId, remoteTabId);

  const workspaceTabs = store.getState().tabs.filter(isWorkspaceTab);
  assert.equal(resolveWorkspacePurposeForTab(workspaceTabs, sharedPath, undefined), "conversation");
  assert.equal(resolveWorkspacePurposeForTab(workspaceTabs, sharedPath, remoteIdentity), "project");
});

test("settings returns to the original tab when the main project and a combination share a path", () => {
  const desktop = createTabStore(null);
  const main = settings.localProjects[0]!;
  const path = main.primaryFolderPath;
  const combinationTab = desktop.getState().addTab(path, {
    localProjectId: "project-combination:existing",
  });
  const baseTab = desktop.getState().addTab(path, { localProjectId: main.id });
  desktop.getState().activateTab(combinationTab);
  desktop.getState().openSettingsTab();
  const settingsTab = desktop.getState().activeTabId!;
  assert.equal(buildRemoteWorkspacePersistPatch(desktop.getState(), []).lastActiveTabIndex, 1);
  desktop.getState().returnFromSettings();
  assert.equal(desktop.getState().activeTabId, combinationTab);

  desktop.getState().activateTab(baseTab);
  desktop.getState().activateTab(settingsTab);
  desktop.getState().returnFromSettings();
  assert.equal(desktop.getState().activeTabId, baseTab);

  desktop.getState().activateTab(combinationTab);
  desktop.getState().openSettingsTab();
  desktop.getState().closeTab(settingsTab);
  assert.equal(desktop.getState().activeTabId, combinationTab);

  desktop.getState().activateTab(combinationTab);
  desktop.getState().openSettingsTab();
  desktop.getState().closeTab(combinationTab);
  desktop.getState().returnFromSettings();
  assert.equal(desktop.getState().activeTabId, baseTab);
});

test("远控恢复 SSH/WSL/Docker 项目，并按 identity 恢复换代后的 session", async () => {
  const targets = [
    { kind: "ssh" as const, host: "example.invalid", username: "fixture" },
    { kind: "wsl" as const, distro: "FixtureDistro" },
    { kind: "docker" as const, container: "fixture-container" },
  ];
  const entries = targets.map((remoteTarget, index) => ({
    kind: "remote" as const,
    workspacePath: "/same",
    workspaceIdentity: buildRemoteWorkspaceIdentity("/same", remoteTarget),
    target: remoteTarget,
    lastOpenedAt: index,
    lastConnectionStatus: "connected" as const,
  }));
  const remoteSettings = appSettingsSchema.parse({
    lastWorkspaceSession: [{ kind: "local", workspacePath: "/same" }, ...entries],
  });
  const tabs = createTabStore(null);
  await restoreRemoteBrowserNavigation({
    settings: remoteSettings,
    target: null,
    services: host(),
    tabStoreApi: tabs,
  });
  assert.deepEqual(
    tabs
      .getState()
      .tabs.filter(isWorkspaceTab)
      .flatMap((tab) => tab.remoteTarget?.kind ?? []),
    ["ssh", "wsl", "docker"],
  );
});

test("浏览器位置优先于桌面激活项目，缺失会话只回到原项目草稿", async () => {
  for (const exists of [true, false]) {
    const tabs = createTabStore(null);
    await restoreRemoteBrowserNavigation({
      settings,
      target,
      services: host(exists),
      tabStoreApi: tabs,
    });
    assert.equal(tabs.getState().activeWorkspacePath, "/b");
    assert.equal(
      useLCodeSessionStore.getState().getWorkspaceState("/b").activeTaskId,
      exists ? "b2" : null,
    );
  }
});

test("已移除项目不能通过同路径新项目复活，identity 不回落到路径", async () => {
  for (const stale of [
    { ...target, localProjectId: "deleted-project" },
    { ...target, workspaceIdentity: "other-host:/b", remoteSessionId: "other-attachment" },
  ]) {
    const tabs = createTabStore(null);
    await restoreRemoteBrowserNavigation({
      settings,
      target: stale,
      services: host(),
      tabStoreApi: tabs,
    });
    assert.equal(tabs.getState().activeWorkspacePath, "/default");
    assert.equal(useLCodeSessionStore.getState().getWorkspaceState("/default").activeTaskId, null);
  }
});

test("目录不存在时进入默认草稿，网络错误保持可区分且迟到结果不写入", async () => {
  const missing = host();
  missing.fileService.stat = async () => {
    throw Object.assign(new Error("missing"), { code: "ENOENT" });
  };
  const tabs = createTabStore(null);
  await restoreRemoteBrowserNavigation({ settings, target, services: missing, tabStoreApi: tabs });
  assert.equal(tabs.getState().activeWorkspacePath, "/default");
  const disconnected = host();
  disconnected.lcodeTaskService.getTaskMeta = async () => {
    throw new Error("disconnected");
  };
  await assert.rejects(
    restoreRemoteBrowserNavigation({
      settings,
      target,
      services: disconnected,
      tabStoreApi: createTabStore(null),
    }),
    /disconnected/,
  );
  const cancelled = createTabStore(null);
  await restoreRemoteBrowserNavigation({
    settings,
    target,
    services: host(),
    tabStoreApi: cancelled,
    isCurrent: () => false,
  });
  assert.equal(cancelled.getState().tabs.length, 0);
});
