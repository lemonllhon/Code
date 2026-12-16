import assert from "node:assert/strict";
import test from "node:test";
import type { LCodeElicitationRequest, LCodePermissionRequest, TabId } from "@lcode/shared";
import {
  getTaskRuntimeState,
  getTaskUiState,
} from "@/features/conversation/store/lcodeSessionStoreSelectors.js";
import { getDefaultWorkspaceState } from "@/features/conversation/store/lcodeSessionStoreTypes.js";
import type { SettingsTabState, WindowTabState } from "@/features/app-shell/store/tabStore.js";
import { deriveRemoteWorkspaceSummary, handleRemoteMobileBack } from "./RemoteMobileHostBridge.js";

test("deriveRemoteWorkspaceSummary 汇总当前工作区、分支、运行中任务与去重后的待审批数", () => {
  const workspaceTabId = "tab-1" as TabId;
  const settingsTabId = "__settings__" as SettingsTabState["id"];
  const tabs: WindowTabState[] = [
    {
      id: workspaceTabId,
      kind: "workspace",
      label: "zcode-app",
      workspacePath: "/workspace/zcode-app",
      workspaceIdentity: "local:zcode-app",
    },
    {
      id: settingsTabId,
      kind: "settings",
      label: "settings",
      returnWorkspaceTabId: workspaceTabId,
    },
  ];

  const baseWorkspace = getDefaultWorkspaceState();
  const baseRuntime = getTaskRuntimeState(baseWorkspace, "t1");
  const baseUi = getTaskUiState(baseWorkspace, "t1");
  const perm1 = {
    requestId: "req-1",
    taskId: "t1",
    kind: "bash",
    title: "Run command",
    options: [],
  } as unknown as LCodePermissionRequest;
  const perm2 = {
    requestId: "req-2",
    taskId: "t1",
    kind: "bash",
    title: "Run command 2",
    options: [],
  } as unknown as LCodePermissionRequest;
  const elic1 = {
    requestId: "elic-1",
    taskId: "t1",
  } as unknown as LCodeElicitationRequest;

  const summary = deriveRemoteWorkspaceSummary({
    tabs,
    activeTabId: settingsTabId,
    activeWorkspacePath: "/workspace/zcode-app",
    activeWorkspaceIdentity: "local:zcode-app",
    lookupGitBranch: ({ workspaceKey }) => (workspaceKey === "local:zcode-app" ? "main" : null),
    workspaces: {
      "local:zcode-app": {
        ...baseWorkspace,
        taskRuntimeByTaskId: {
          t1: { ...baseRuntime, status: "streaming", error: null },
          t2: { ...baseRuntime, status: "idle", error: null },
        },
        taskUiByTaskId: {
          t1: {
            ...baseUi,
            permissionRequest: perm1,
            pendingPermissionRequests: [perm1, perm2],
            elicitationRequest: elic1,
            pendingElicitationRequests: [],
          },
        },
      },
    },
  });

  assert.deepEqual(summary, {
    workspaceName: "zcode-app",
    gitBranch: "main",
    agentState: "waiting_approval",
    runningTasks: 1,
    pendingApprovals: 3,
  });
});

interface FakeElement {
  id: string;
  getAttribute: (name: string) => string | null;
  closest: (selector: string) => FakeElement | null;
  getClientRects: () => Array<{ width: number; height: number }>;
  click: () => void;
  dispatchEvent: (event: { type?: string; key?: string }) => boolean;
  querySelector: (selector: string) => FakeElement | null;
}

test("handleRemoteMobileBack 按弹窗 → 抽屉遮罩 → 设置页 → 二级主视图 → 根视图逐层消费", () => {
  const clicks: string[] = [];
  const dispatchedKeys: string[] = [];

  function makeElement(
    id: string,
    attrs: Record<string, string> = {},
    children: { close?: FakeElement } = {},
  ): FakeElement {
    const el: FakeElement = {
      id,
      getAttribute: (name: string) => attrs[name] ?? null,
      closest: (selector: string) => {
        if (selector.includes('[aria-hidden="true"]') && attrs["aria-hidden"] === "true") {
          return el;
        }
        return null;
      },
      getClientRects: () => [{ width: 100, height: 40 }],
      click: () => {
        clicks.push(id);
      },
      dispatchEvent: (event: { type?: string; key?: string }) => {
        dispatchedKeys.push(`${id}:${event.type}:${event.key}`);
        return true;
      },
      querySelector: (selector: string) => {
        if (selector.includes("dialog-close") && children.close) return children.close;
        return null;
      },
    };
    return el;
  }

  class FakeKeyboardEvent {
    type: string;
    key: string;
    constructor(type: string, init: { key: string }) {
      this.type = type;
      this.key = init.key;
    }
  }

  // 1. 弹窗打开时优先消费并派发 Escape / 点击关闭按钮
  const dialogClose = makeElement("dialog-close", { "data-slot": "dialog-close" });
  const dialog = makeElement(
    "open-dialog",
    { role: "dialog", "data-state": "open" },
    { close: dialogClose },
  );
  const backdrop = makeElement("drawer-backdrop", {
    "data-workspace-drawer-backdrop": "true",
    "aria-hidden": "true",
  });
  let settingsActive = true;
  let returnedFromSettings = 0;

  const docWithOverlay = {
    defaultView: { KeyboardEvent: FakeKeyboardEvent },
    activeElement: dialog,
    querySelectorAll: () => [dialog],
    querySelector: (selector: string) =>
      selector.includes("data-workspace-drawer-backdrop") ? backdrop : null,
    getElementById: () => null,
  } as unknown as Document;

  assert.equal(
    handleRemoteMobileBack(docWithOverlay, {
      isSettingsActive: () => settingsActive,
      returnFromSettings: () => {
        returnedFromSettings += 1;
      },
    }),
    true,
  );
  assert.deepEqual(dispatchedKeys, ["open-dialog:keydown:Escape", "open-dialog:keyup:Escape"]);
  assert.deepEqual(clicks, ["dialog-close"]);
  assert.equal(returnedFromSettings, 0);

  // 2. 无弹窗时关闭移动端抽屉遮罩（即使带 aria-hidden="true"）
  clicks.length = 0;
  const docWithDrawer = {
    defaultView: { KeyboardEvent: FakeKeyboardEvent },
    activeElement: null,
    querySelectorAll: () => [],
    querySelector: (selector: string) =>
      selector.includes("data-workspace-drawer-backdrop") ? backdrop : null,
    getElementById: () => null,
  } as unknown as Document;

  assert.equal(
    handleRemoteMobileBack(docWithDrawer, {
      isSettingsActive: () => settingsActive,
      returnFromSettings: () => {
        returnedFromSettings += 1;
      },
    }),
    true,
  );
  assert.deepEqual(clicks, ["drawer-backdrop"]);

  // 3. 抽屉已关闭时退出设置层
  const docWithSettings = {
    defaultView: { KeyboardEvent: FakeKeyboardEvent },
    activeElement: null,
    querySelectorAll: () => [],
    querySelector: () => null,
    getElementById: () => null,
  } as unknown as Document;

  assert.equal(
    handleRemoteMobileBack(docWithSettings, {
      isSettingsActive: () => settingsActive,
      returnFromSettings: () => {
        returnedFromSettings += 1;
        settingsActive = false;
      },
    }),
    true,
  );
  assert.equal(returnedFromSettings, 1);

  // 4. 自动化视图打开时点击顶栏返回按钮
  clicks.length = 0;
  const automationsAnchor = makeElement("automations-main-toast-anchor");
  const navBack = makeElement("desktop-top-nav-back");
  const docWithAutomations = {
    defaultView: { KeyboardEvent: FakeKeyboardEvent },
    activeElement: null,
    querySelectorAll: () => [],
    querySelector: (selector: string) =>
      selector.includes("desktop-top-nav-back") ? navBack : null,
    getElementById: (id: string) =>
      id === "automations-main-toast-anchor" ? automationsAnchor : null,
  } as unknown as Document;

  assert.equal(
    handleRemoteMobileBack(docWithAutomations, {
      isSettingsActive: () => false,
      returnFromSettings: () => {},
    }),
    true,
  );
  assert.deepEqual(clicks, ["desktop-top-nav-back"]);

  // 5. 处于根会话视图时返回 false，交还宿主退出至设备库
  const shellEl = makeElement("workspace-shell");
  const chatFrameEl = makeElement("chat-frame");
  const docAtRoot = {
    defaultView: { KeyboardEvent: FakeKeyboardEvent },
    activeElement: null,
    querySelectorAll: () => [],
    querySelector: (selector: string) => {
      if (selector.includes("data-workspace-shell")) return shellEl;
      if (selector.includes("data-workspace-conversation-frame")) return chatFrameEl;
      if (selector.includes("desktop-top-nav-back")) return navBack;
      return null;
    },
    getElementById: () => null,
  } as unknown as Document;

  assert.equal(
    handleRemoteMobileBack(docAtRoot, {
      isSettingsActive: () => false,
      returnFromSettings: () => {},
    }),
    false,
  );
});
