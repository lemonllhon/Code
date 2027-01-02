/* eslint-disable max-lines -- 隔离 IO 夹具集中维护项目、远端历史及目录错误，保持真实 Root hook 的状态流转路径。 */
import { useLCodeStore } from "@/shared/store/StoreProvider.js";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  buildRemoteWorkspaceIdentity,
  emptySidebarOrganization,
  sidebarOrganizationRequestSchema,
  type SidebarEntryRef,
  type SidebarOrganization,
  type AppSettings,
  type LspSettingsFailure,
  type LspWorkspaceStatus,
} from "@lcode/shared";
import type { IServiceAccessor, WorktreeBinding, LCodeTaskListQuery } from "@lcode/services";
import {
  applySidebarMutations,
  SidebarSectionLimitError,
} from "../../../services/src/domains/workspace-git/sidebar-organization/domain/transition.js";
import { WorkspaceSidebar } from "@/features/sidebar/WorkspaceSidebar.js";
import { SidebarOrganizationProvider } from "@/features/sidebar/hooks/useSidebarOrganization.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { TabStoreProvider, useTabStoreApi } from "@/features/app-shell/store/TabStoreProvider.js";
import { isWorkspaceTab } from "@/features/app-shell/store/tabStore.js";
import { StoreProvider } from "@/shared/store/StoreProvider.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import {
  createHistoryRemovalFixture,
  SavedHistoryFixture,
  type HistoryRemovalActions,
} from "./sidebar-history-removal.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { useLCodeSessionStore } from "@/features/conversation/store/lcodeSessionStore.js";
import { useRemoteWorkspaceSessionStore } from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
import { createProjectWorkspacePreparation } from "@/features/sidebar/hooks/useProjectWorkspacePreparation.js";
import { useWorktreeLifecycleStore } from "@/features/worktree/store/worktreeLifecycleStore.js";
import { useWorktreeSettingsNavigation } from "@/features/worktree/store/worktreeSidebarStore.js";
import { usePaneLayoutStore } from "@/features/conversation/workbench/paneLayoutStore.js";
import { ConfirmDialogHost } from "@/shared/components/ConfirmDialog.js";
import { platform } from "./git-backup-platform.js";
import { services as defaults } from "./sidebar-file-tree-service.js";
import { createSidebarFixtureData } from "./sidebar-organization-data.js";
import { createHeldSidebarProjectCommands } from "./sidebar-project-service.js";
import { installSidebarExecutionSets } from "./sidebar-execution-set-service.js";
import { installMemberReuseFixture } from "./sidebar-member-reuse-fixture.js";
import { installSidebarMenuServices } from "./worktree-sidebar-menu-service.js";
import { installSidebarBasesFixture, SidebarBasesFixture } from "./sidebar-collaboration-bases.js";
import "@/styles/index.css";
import {
  installMigrationCompletion,
  MigrationCompletionFixture,
  AgentsFileProbe,
} from "./migration-completion.js";

const noop = () => {};
const subscribe = () => ({ dispose: noop });
const origin = "/fixture/repo";
const params = new URLSearchParams(location.search);
const target = params.has("wsl")
  ? { kind: "wsl" as const, distro: "FixtureDistro" }
  : { kind: "ssh" as const, host: "example.invalid", username: "fixture", port: 22 };
const identity = buildRemoteWorkspaceIdentity(origin, target);
const savedHistory = params.has("saved-history");
let { tasks, bindings, tabs, facts } = createSidebarFixtureData(
  origin,
  identity,
  target,
  params.has("sorting"),
  params.has("child-sorting"),
);
if (params.has("standalone")) {
  bindings[0] = {
    ...bindings[0]!,
    taskId: undefined,
    ownerRef: { kind: "worktree", worktreeId: "tree-a" },
  };
}
let snapshot: SidebarOrganization =
  JSON.parse(localStorage.getItem("sidebar-fixture-organization") || "null") ??
  emptySidebarOrganization();
if (params.has("empty")) {
  tasks = [];
  bindings = [];
}
if (params.has("migration")) {
  tasks = JSON.parse(localStorage.getItem("migration-fixture-tasks") || "[]");
  bindings = [];
}
if (params.has("project-lifecycle")) {
  bindings = [];
  tasks = tasks.filter((task) => !task.executionBindingId);
}
const listeners = new Set<(state: SidebarOrganization) => void>();
const lspListeners = new Set<() => void>();
let lspStatuses: LspWorkspaceStatus[] = [];
const lspReads: string[][] = [];
const lspUpdates: unknown[] = [];
const lspUpdateFailures = new Map<string, LspSettingsFailure | "throw">();
const calls: Array<{ method: string; params: unknown }> = [];
let rejectDeletion = false;
const readFailures = new Map<string, string>();
const heldReads = new Map<string, (error?: string) => void>();
const holdNextReads = new Set<string>();
async function listWorktrees(scope: { workspacePath: string; workspaceIdentity?: string }) {
  const key = scope.workspaceIdentity || scope.workspacePath;
  facts.sourceReads.push(key);
  if (holdNextReads.delete(key))
    await new Promise<void>((resolve, reject) => {
      heldReads.set(key, (error) => {
        heldReads.delete(key);
        if (error) reject(new Error(error));
        else resolve();
      });
    });
  const error = readFailures.get(key);
  if (error) throw new Error(error);
  return bindings.filter(
    (binding) =>
      binding.originalWorkspaceIdentity === scope.workspaceIdentity &&
      binding.originalWorkspacePath === scope.workspacePath,
  );
}
const broadcast = { send: async () => {}, onMessage: subscribe } as never;
const settings: Partial<AppSettings> = JSON.parse(
  localStorage.getItem("sidebar-fixture-projects") || "null",
) ?? {
  recentProjects: [origin],
  localProjects: [
    { id: "project", name: "网站项目", primaryFolderPath: origin, sourceFolderPaths: [origin] },
  ],
  remoteWorkspaceSessions: [],
};
if (params.has("archived-combination") && !localStorage.getItem("sidebar-fixture-projects")) {
  const main = { ...settings.localProjects![0]!, revision: 1, archivedAt: 1 };
  const projectCombinationId = "project-combination:archived";
  settings.localProjects = [main];
  settings.projectDefinitions = {
    version: 1,
    projects: [main, { ...main, id: projectCombinationId, baseProjectId: main.id }],
  };
  tasks = tasks.map((task) =>
    task.taskId === "archived" && !task.workspaceIdentity
      ? { ...task, projectCombinationId }
      : task,
  );
}
if (params.has("implicit-project") && !localStorage.getItem("sidebar-fixture-projects")) {
  settings.localProjects = [];
  tabs = tabs.map(({ localProjectId: _id, ...tab }) => tab);
}
const combinationOwner = params.get("combination-owner") ?? undefined;
if (combinationOwner) {
  tasks = tasks.map((task) =>
    ["second", "pinned", "archived"].includes(task.taskId)
      ? { ...task, projectCombinationId: combinationOwner }
      : task,
  );
  bindings[0] = { ...bindings[0]!, projectId: combinationOwner };
}
const historyFixture = createHistoryRemovalFixture({
  enabled: savedHistory,
  settings,
  origin,
  target,
  defaults,
  calls,
  facts,
  registerConnected: (sessionId) => registerRemote(sessionId),
});
const projectCommands = createHeldSidebarProjectCommands(settings, calls);
let deniedOrganizationWrites = 0;
let holdOrganizationWrite = false;
let releaseOrganizationWrite: (() => void) | undefined;
let lostOrganizationReplies = 0;
let advanceAfterCommit = false;
let receiptUnavailable = false;
let snapshotUnavailable = false;
let holdInitialSnapshot = params.has("hold-initial-organization-read");
let rejectInitialSnapshot: (() => void) | undefined;
let emitOrganizationChanges = true;
const organizationReceipts = new Map<string, number>();
function appendExternalSection() {
  snapshot = applySidebarMutations(snapshot, [
    { type: "create", section: { id: "external", title: "其它窗口", entries: [] } },
  ]);
  listeners.forEach((listener) => listener(snapshot));
}
const services = {
  ...defaults,
  broadcastService: broadcast,
  sidebarOrganizationService: {
    getSnapshot: async () => {
      if (holdInitialSnapshot) {
        holdInitialSnapshot = false;
        await new Promise<never>((_, reject) => {
          rejectInitialSnapshot = () => reject(new Error("Fixture initial snapshot reply lost"));
        });
      }
      if (snapshotUnavailable) throw new Error("Fixture organization snapshot unavailable");
      return structuredClone(snapshot);
    },
    getOperationReceipt: async (raw: unknown) => {
      const input = sidebarOrganizationRequestSchema.parse(raw);
      calls.push({ method: "organizationReceipt", params: input });
      if (receiptUnavailable) throw new Error("Fixture organization receipt unavailable");
      const appliedRevision = organizationReceipts.get(JSON.stringify(input));
      return appliedRevision === undefined
        ? null
        : { appliedRevision, snapshot: structuredClone(snapshot) };
    },
    onDidChange: (listener: (state: SidebarOrganization) => void) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    apply: async (raw: unknown) => {
      const input = sidebarOrganizationRequestSchema.parse(raw);
      calls.push({ method: "organize", params: input });
      if (deniedOrganizationWrites > 0) {
        deniedOrganizationWrites--;
        throw new Error("Fixture organization write failure");
      }
      if (holdOrganizationWrite) {
        holdOrganizationWrite = false;
        await new Promise<void>((resolve) => {
          releaseOrganizationWrite = resolve;
        });
        releaseOrganizationWrite = undefined;
      }
      const key = JSON.stringify(input);
      let appliedRevision = organizationReceipts.get(key);
      if (appliedRevision === undefined) {
        if (input.expectedRevision !== snapshot.revision)
          return { status: "conflict", snapshot: structuredClone(snapshot) };
        try {
          snapshot = applySidebarMutations(snapshot, input.mutations);
        } catch (error) {
          if (!(error instanceof SidebarSectionLimitError)) throw error;
          return {
            status: "rejected",
            reason: "section-limit",
            snapshot: structuredClone(snapshot),
          };
        }
        appliedRevision = snapshot.revision;
        organizationReceipts.set(key, appliedRevision);
        if (advanceAfterCommit) {
          advanceAfterCommit = false;
          appendExternalSection();
        }
        localStorage.setItem("sidebar-fixture-organization", JSON.stringify(snapshot));
        if (!snapshotUnavailable && emitOrganizationChanges)
          listeners.forEach((listener) => listener(structuredClone(snapshot)));
      }
      if (lostOrganizationReplies > 0) {
        lostOrganizationReplies--;
        throw new Error("Fixture lost organization reply after commit");
      }
      return { status: "applied", appliedRevision, snapshot: structuredClone(snapshot) };
    },
  },
  settingService: {
    ...defaults.settingService,
    getLspWorkspaceStatuses: async ({ workspacePaths }: { workspacePaths: string[] }) => {
      lspReads.push(workspacePaths);
      return workspacePaths.map(
        (workspacePath) =>
          lspStatuses.find((item) => item.workspacePath === workspacePath) ?? { workspacePath },
      );
    },
    onDynamicLspWorkspaceStatusesChanged: () => (listener: () => void) => {
      lspListeners.add(listener);
      return { dispose: () => lspListeners.delete(listener) };
    },
    updateLspSettings: async (request: {
      workspacePath: string;
      root: string;
      kind: string;
      value?: boolean;
    }) => {
      lspUpdates.push(request);
      const forced = lspUpdateFailures.get(request.workspacePath);
      if (forced) {
        lspUpdateFailures.delete(request.workspacePath);
        if (forced === "throw") throw new Error("Simulated LSP write error");
        return forced;
      }
      if (request.kind === "enabled" && typeof request.value === "boolean") {
        const nextEnabled = request.value;
        lspStatuses = lspStatuses.map((item) =>
          item.root
            ? {
                ...item,
                enabled: nextEnabled,
                running: nextEnabled ? item.running : false,
                ...(nextEnabled ? {} : { activeServers: undefined }),
              }
            : item,
        );
      } else if (request.kind === "trusted" && typeof request.value === "boolean") {
        const nextTrusted = request.value;
        lspStatuses = lspStatuses.map((item) =>
          item.root === request.root || item.workspacePath === request.workspacePath
            ? {
                ...item,
                trusted: nextTrusted,
                running: nextTrusted ? item.running : false,
                ...(nextTrusted ? {} : { activeServers: undefined }),
              }
            : item,
        );
      }
      lspListeners.forEach((listener) => listener());
    },
    get: async () => ({ ...(await defaults.settingService.get()), ...settings }),
    update: historyFixture.update,
    mutateProject: historyFixture.mutateProject(projectCommands.mutateProject),
  },
  ...historyFixture.services,
  fileService: {
    ...defaults.fileService,
    stat: async ({ path }: { path: string }) => {
      calls.push({ method: "localStat", params: { path } });
      if (path.includes("missing")) throw new Error("Fixture directory not found");
      return { type: "directory", path };
    },
  },
  worktreeService: {
    ...defaults.worktreeService,
    list: listWorktrees,
    getBinding: async ({ taskId }: { taskId: string }) =>
      bindings.find(
        (binding) =>
          binding.taskId === taskId ||
          binding.id === tasks.find((task) => task.taskId === taskId)?.executionBindingId,
      ) ?? null,
    getCapabilities: async ({ workspacePath }: { workspacePath: string }) => ({
      supported: true,
      create: !(location.search.includes("noBackendGit") && workspacePath === "/fixture/backend"),
      integrate: true,
      archive: true,
      restore: true,
    }),
  },
  lcodeTaskService: {
    ...defaults.lcodeTaskService,
    listGroupedTaskViewStructure: async () => ({ groups: [], members: [], topLevelOrders: [] }),
  },
  windowControllerService: {
    ...defaults.windowControllerService,
    listTaskList: async ({ kind, workspaceScopes }: LCodeTaskListQuery) => {
      const items = tasks.filter(
        (task) =>
          workspaceScopes.some(
            (scope) =>
              (scope.workspaceIdentity || scope.workspacePath) ===
              (task.workspaceIdentity || task.workspacePath),
          ) &&
          (kind === "archived"
            ? task.archivedAt
            : !task.archivedAt && (kind === "pinned" ? task.pinnedAt : !task.pinnedAt)),
      );
      return {
        items: structuredClone(items).map((task) => ({
          ...task,
          sourceAvailability: "online" as const,
          liveStatus: "completed" as const,
        })),
        total: items.length,
        hasMore: false,
      };
    },
  },
} as IServiceAccessor;
const menuControl = installSidebarMenuServices(
  services,
  calls,
  () => tasks,
  (next) => {
    tasks = next;
    for (const task of next)
      useLCodeSessionStore
        .getState()
        .bumpTaskListVersion(task.workspacePath, task.workspaceIdentity);
  },
);
Object.assign(services.lcodeAgentService, {
  releaseIdleWorkspace: async (scope: { workspacePath: string; workspaceIdentity?: string }) => {
    calls.push({ method: "releaseIdleWorkspace", params: scope });
    return true;
  },
});
Object.assign(services.lcodeTaskService, {
  releaseWorkspacePreparation: async (scope: {
    workspacePath: string;
    workspaceIdentity?: string;
  }) => {
    calls.push({ method: "releaseWorkspacePreparation", params: scope });
  },
  deleteWorkspaceTasks: async (scope: {
    workspacePath: string;
    workspaceIdentity?: string;
    projectCombinationId?: string;
  }) => {
    calls.push({ method: "deleteWorkspaceTasks", params: scope });
    if (rejectDeletion) throw new Error("Fixture permanent deletion failed");
    tasks = tasks.filter(
      (task) =>
        (task.workspaceIdentity?.trim() || task.workspacePath) !==
          (scope.workspaceIdentity?.trim() || scope.workspacePath) ||
        (scope.projectCombinationId && task.projectCombinationId !== scope.projectCombinationId),
    );
    useLCodeSessionStore
      .getState()
      .bumpTaskListVersion(scope.workspacePath, scope.workspaceIdentity);
  },
  unarchiveTask: async ({ taskId }: { taskId: string }) => {
    tasks = tasks.map((task) =>
      task.taskId === taskId ? { ...task, archivedAt: undefined } : task,
    );
    useLCodeSessionStore.getState().bumpTaskListVersion(origin);
    return tasks.find((task) => task.taskId === taskId);
  },
  deleteTask: async ({ taskId }: { taskId: string }) => {
    menuControl.assertCanDelete(taskId);
    calls.push({ method: "delete", params: { taskId } });
    tasks = tasks.filter((task) => task.taskId !== taskId);
  },
  deleteArchivedTasks: async ({
    taskIds,
    workspaceIdentity,
  }: {
    taskIds: string[];
    workspaceIdentity?: string;
  }) => {
    const deletedTaskIds = tasks
      .filter(
        (task) =>
          taskIds.includes(task.taskId) &&
          task.archivedAt &&
          task.workspaceIdentity === workspaceIdentity,
      )
      .map((task) => task.taskId);
    for (const taskId of deletedTaskIds) calls.push({ method: "delete", params: { taskId } });
    tasks = tasks.filter(
      (task) =>
        !deletedTaskIds.includes(task.taskId) || task.workspaceIdentity !== workspaceIdentity,
    );
    return {
      deletedTaskIds,
      skippedTaskIds: taskIds.filter((id) => !deletedTaskIds.includes(id)),
      failedTaskIds: [],
    };
  },
});
Object.assign(services.lcodeTaskService, {
  listTaskList: async () => ({
    items: tasks.filter(
      (task) => task.workspaceIdentity === identity && !task.archivedAt && !task.pinnedAt,
    ),
    total: 2,
    hasMore: false,
  }),
  listPinnedTasks: async () => ({ items: [], total: 0, hasMore: false }),
});
const remoteServices = {
  ...services,
  sidebarOrganizationService: undefined,
  fileService: {
    ...services.fileService,
    stat: async ({ path }: { path: string }) => {
      calls.push({ method: "remoteStat", params: { path, identity } });
      if (path.includes("missing")) throw new Error("Remote directory not found");
      return { type: "directory" };
    },
  },
  worktreeService: {
    ...services.worktreeService,
    list: listWorktrees,
  },
} as IServiceAccessor;
const executionSetFixtures = installSidebarExecutionSets(
  services,
  remoteServices,
  tasks,
  origin,
  identity,
  calls,
  params.has("sets"),
  params.has("many-set-repositories") ? 20 : 2,
  combinationOwner,
);
const { localSet, remoteSet } = executionSetFixtures;
tasks = executionSetFixtures.tasks;
if (params.has("member-reuse"))
  installMemberReuseFixture(settings, tabs, tasks, localSet.bindings(), services);
if (params.has("sets") && params.has("child-sorting")) {
  const parent = tasks.find((task) => task.title === "协作工作集会话")!;
  tasks.push({
    ...parent,
    taskId: "set-child",
    title: "协作工作集子会话",
    updatedAt: Date.now() + 1000,
  });
}
if (params.has("sets") && params.has("set-pagination")) {
  const parent = tasks.find((task) => task.title === "协作工作集会话")!;
  for (let index = 1; index <= 24; index += 1)
    tasks.push({
      ...parent,
      taskId: `pagination-set-${index}`,
      title: `工作集分页会话 ${String(index).padStart(2, "0")}`,
      updatedAt: Date.now() + index,
    });
}
installMigrationCompletion(services, settings, origin, (next) => {
  tasks = next;
});
const store = useRemoteWorkspaceSessionStore.getState();
store.registerBaseServices(services);
function registerRemote(sessionId = "remote") {
  store.registerSession({
    sessionId,
    workspacePath: origin,
    workspaceIdentity: identity,
    target,
    services: remoteServices,
  });
  store.bindWorkspaceIdentity(identity, sessionId);
}
if (!savedHistory) registerRemote();
let releaseProjectPreparation: (() => void) | undefined;
let projectPreparationGate: Promise<void> | undefined;
let failProjectPreparation = false;
const prepareProject = createProjectWorkspacePreparation({
  getSettings: () => services.settingService.get(),
  loadCredential: async () => "fixture-password",
  sessions: () => Object.values(useRemoteWorkspaceSessionStore.getState().sessionsById),
  bindings: () => useRemoteWorkspaceSessionStore.getState().sessionIdByWorkspaceIdentity,
  connect: async (target) => {
    facts.connects++;
    const sessionId = `prepared-${facts.connects}`;
    await projectPreparationGate;
    if (failProjectPreparation) throw new Error("Fixture project connection failed");
    // 与真实 Desktop 的 MessagePort 注册一致：设备连接不自带 workspace identity。
    useRemoteWorkspaceSessionStore.getState().registerSession({
      sessionId,
      target,
      services: remoteServices,
    });
    return sessionId;
  },
  dispose: async (id) => useRemoteWorkspaceSessionStore.getState().unregisterSession(id),
  retain: noop,
  bind: (key, id) => useRemoteWorkspaceSessionStore.getState().bindWorkspaceIdentity(key, id),
  bindContext: async () => {
    await projectPreparationGate;
    if (failProjectPreparation) throw new Error("Fixture project binding failed");
  },
  reconnect: async () => {
    throw new Error("Fixture must restore from the saved device profile");
  },
  isDesktop: () => true,
});
if (params.has("prepare-project"))
  useRemoteWorkspaceSessionStore.getState().unregisterSession("remote");
Object.assign(globalThis, {
  __sidebarOrganization: {
    lspReads,
    lspUpdates,
    failNextLspUpdate: (workspacePath: string, reason: LspSettingsFailure | "throw") => {
      lspUpdateFailures.set(workspacePath, reason);
    },
    setLspStatuses: (statuses: LspWorkspaceStatus[]) => {
      lspStatuses = statuses;
      lspListeners.forEach((listener) => listener());
    },
    settingsTarget: () => useWorktreeSettingsNavigation.getState().target,
    projectTaskSnapshot: () => structuredClone(tasks),
    menuControl,
    tasks: () => structuredClone(tasks),
    touchTask: (taskId: string) => {
      tasks = tasks.map((task) =>
        task.taskId === taskId
          ? { ...task, updatedAt: Date.now() + 60000, title: `${task.title}（活动更新）` }
          : task,
      );
      const task = tasks.find((task) => task.taskId === taskId);
      if (task)
        useLCodeSessionStore
          .getState()
          .bumpTaskListVersion(task.workspacePath, task.workspaceIdentity);
    },
    facts,
    calls,
    snapshot: () => snapshot,
    identity,
    origin,
    settings: () => settings,
    projectPreparation: {
      preconnect: async () => {
        const device = (await services.settingService.get()).remoteDevices?.devices[0];
        if (!device) throw new Error("Fixture saved device missing");
        useRemoteWorkspaceSessionStore.getState().registerSession({
          sessionId: "prepared-online",
          target: device.target,
          services: remoteServices,
        });
      },
      hold: () => {
        projectPreparationGate = new Promise((resolve) => {
          releaseProjectPreparation = resolve;
        });
      },
      release: () => {
        releaseProjectPreparation?.();
        projectPreparationGate = undefined;
      },
      fail: (fail: boolean) => {
        failProjectPreparation = fail;
      },
      disconnect: () => {
        for (const id of Object.keys(useRemoteWorkspaceSessionStore.getState().sessionsById))
          if (id.startsWith("prepared-"))
            useRemoteWorkspaceSessionStore.getState().unregisterSession(id);
      },
    },
    rejectDeletion: (reject: boolean) => {
      rejectDeletion = reject;
    },
    ...historyFixture.actions,
    holdProjectSave: projectCommands.hold,
    releaseProjectSave: projectCommands.release,
    isProjectSaveHeld: projectCommands.pending,
    executionSets: () => [localSet.snapshot(), remoteSet.snapshot()],
    failExecutionSet: () => localSet.fail(),
    updateExecutionSetProject: () => localSet.updateProject(),
    removeExecutionSetMember: () => localSet.removeMember(),
    setReadError: (remote: boolean, error: string | null, refresh = true) => {
      const key = remote ? identity : origin;
      if (error) readFailures.set(key, error);
      else readFailures.delete(key);
      if (refresh) useWorktreeLifecycleStore.getState().invalidate(origin);
    },
    holdNextRead: () => holdNextReads.add(origin),
    releaseRead: (error?: string) => heldReads.get(origin)?.(error),
    hasHeldRead: () => heldReads.has(origin),
    online: registerRemote,
    offline: () => {
      useRemoteWorkspaceSessionStore.getState().unregisterSession("remote");
    },
    markRemoteUnread: () => {
      tasks = tasks.map((task) =>
        task.taskId === "remote" ? { ...task, unreadAt: Date.now() } : task,
      );
      useLCodeSessionStore.getState().bumpTaskListVersion(origin, identity);
    },
    setStatus: (id: string, status: WorktreeBinding["status"]) => {
      bindings = bindings.map((binding) => (binding.id === id ? { ...binding, status } : binding));
      useWorktreeLifecycleStore.getState().invalidate(origin);
    },
    rejectNextOrganizationWrites: (count: number) => {
      deniedOrganizationWrites = count;
    },
    loseNextOrganizationReplies: ({
      concurrent = false,
      receipt = false,
      snapshot = false,
      emitChange = true,
    } = {}) => {
      lostOrganizationReplies = 2;
      advanceAfterCommit = concurrent;
      receiptUnavailable = receipt;
      snapshotUnavailable = snapshot;
      emitOrganizationChanges = emitChange;
    },
    restoreOrganizationReplies: () => {
      lostOrganizationReplies = 0;
      receiptUnavailable = false;
      snapshotUnavailable = false;
      emitOrganizationChanges = true;
    },
    holdNextOrganizationWrite: () => {
      holdOrganizationWrite = true;
    },
    hasHeldOrganizationWrite: () => Boolean(releaseOrganizationWrite),
    releaseOrganizationWrite: () => releaseOrganizationWrite?.(),
    hasHeldInitialSnapshot: () => Boolean(rejectInitialSnapshot),
    rejectInitialSnapshot: () => rejectInitialSnapshot?.(),
    replaceOrganizationSource: (replacement: SidebarOrganization) => {
      useRemoteWorkspaceSessionStore.getState().registerBaseServices({
        ...services,
        sidebarOrganizationService: {
          ...services.sidebarOrganizationService!,
          getSnapshot: async () => structuredClone(replacement),
          onDidChange: subscribe,
          apply: async (raw: unknown) => {
            calls.push({ method: "replacementOrganize", params: raw });
            return { status: "conflict", snapshot: structuredClone(replacement) };
          },
        },
      });
    },
    setDefaultTargetExternally: (sectionId: string, defaultTargetRef: SidebarEntryRef) => {
      const section = snapshot.sections.find((item) => item.id === sectionId)!;
      snapshot = applySidebarMutations(snapshot, [
        {
          type: "editSection",
          sectionId,
          title: section.title,
          entries: section.entries,
          defaultTargetRef,
        },
      ]);
      listeners.forEach((listener) => listener(structuredClone(snapshot)));
    },
    moveExternally: (entry: SidebarEntryRef, sectionId: string | null) => {
      snapshot = applySidebarMutations(snapshot, [{ type: "move", entries: [entry], sectionId }]);
      listeners.forEach((listener) => listener(structuredClone(snapshot)));
    },
    externalSection: appendExternalSection,
    splitSecondaryPane: (workspacePath: string, workspaceIdentity?: string) => {
      usePaneLayoutStore.getState().splitPane("workspace-main", "row", {
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
      });
    },
    secondaryPaneWorkspaceKeys: () =>
      Object.values(usePaneLayoutStore.getState().panes).map(
        ({ workspaceScope }) =>
          workspaceScope.workspaceIdentity?.trim() || workspaceScope.workspacePath,
      ),
  },
});
const theme = params.get("theme") || "zai-dark";
document.documentElement.classList.toggle("dark", ["zai-dark", "inkpurple"].includes(theme));
document.documentElement.classList.add(`theme-${theme}`);
function Fixture({
  onRemoveRemoteProject,
  onReconnect,
  onSelectLocalProject,
  onCreateLocalProject,
  onOpenRemoteHistory,
}: HistoryRemovalActions) {
  const api = useTabStoreApi();
  const [ready, setReady] = useState(false);
  const setTheme = useLCodeStore((state) => state.setTheme);
  useEffect(() => {
    Object.assign(
      (globalThis as { __sidebarOrganization?: Record<string, unknown> }).__sidebarOrganization ??
        {},
      {
        openTabWorkspaceKeys: () =>
          api
            .getState()
            .tabs.filter(isWorkspaceTab)
            .map((tab) => tab.workspaceIdentity?.trim() || tab.workspacePath),
        tabState: () => {
          const s = api.getState();
          return {
            activeTabId: s.activeTabId,
            activeWorkspacePath: s.activeWorkspacePath,
            tabs: s.tabs,
          };
        },
      },
    );
    setTheme(theme as never);
    api.setState({
      tabs: historyFixture
        .tabs(tabs, params.has("opened"))
        .filter(
          (tab) =>
            !params.has("project-lifecycle") ||
            tab.workspaceIdentity ||
            tab.workspacePurpose === "conversation" ||
            settings.recentProjects?.includes(tab.workspacePath) ||
            (settings.projectDefinitions?.projects ?? settings.localProjects)?.some(
              (project) => project.primaryFolderPath === tab.workspacePath,
            ),
        ),
      activeTabId: "project",
      activeWorkspacePath: origin,
    });
    setReady(true);
  }, [api, setTheme]);
  return (
    <main className="flex h-dvh bg-background text-foreground">
      {params.has("migration") ? <MigrationCompletionFixture origin={origin} /> : null}
      {params.has("agents-probe") ? <AgentsFileProbe origin={origin} /> : null}
      {params.has("bases") ? <SidebarBasesFixture /> : null}
      {params.has("project-navigation") ? (
        <div>
          <button onClick={() => void onSelectLocalProject?.(origin)}>再次打开本地目录</button>
          <button
            onClick={() =>
              void onCreateLocalProject?.({ name: "不覆盖原名称", sourceFolderPaths: [origin] })
            }
          >
            再次添加本地项目
          </button>
          <button onClick={() => void onOpenRemoteHistory?.(identity)}>再次添加远程项目</button>
        </div>
      ) : null}
      <div className="w-80 max-w-full shrink-0 bg-sidebar">
        {ready ? (
          <WorkspaceSidebar
            isDesktop={params.has("desktop")}
            workspacePath={origin}
            theme={theme as never}
            onSelectTask={(path, id, scope, _remoteSessionId, _unreadAt, projectId) => {
              facts.selected = `${path}:${id}:${scope || ""}`;
              facts.selectedProjectId = projectId;
            }}
            onStartDraftInWorkspace={async (workspacePath, workspaceIdentity) => {
              if (params.has("prepare-project"))
                await prepareProject({ workspacePath, workspaceIdentity });
              facts.drafts++;
            }}
            onCreateTask={(request) => {
              facts.creates.push(request);
            }}
            onCreateConversationTask={() => {
              facts.drafts++;
            }}
            onOpenFolderFromWorkspaceMenu={noop}
            onConnectRemote={async () => "remote"}
            onSelectRemoteProject={async () => {}}
            onCancelRemoteProject={async () => {}}
            onRemoveRemoteProject={onRemoveRemoteProject}
            onReconnectRemoteWorkspace={historyFixture.reconnect(onReconnect)}
            onOpenRemoteWorkspace={noop}
            reconnectingRemoteWorkspaceKeys={[]}
            remoteWorkspaceErrorByWorkspaceKey={{}}
            onOpenCommandCenter={noop}
            hideTopSpacer
          />
        ) : null}
      </div>
      <textarea
        aria-label="Composer"
        className="hidden sm:block m-4 h-24 min-w-0 flex-1 rounded-lg bg-input p-4"
        defaultValue="保持编辑焦点"
      />
    </main>
  );
}
installSidebarBasesFixture(services, calls);
createRoot(document.getElementById("root")!).render(
  <PlatformProvider
    platform={{
      ...platform,
      openInEditor: async (editorId, path, options) => {
        calls.push({ method: "open-editor", params: { editorId, path, options } });
        return { success: true };
      },
      openInFileManager: async (path) => {
        calls.push({ method: "open-native-folder", params: { path } });
        return { success: true };
      },
      canSelectFilePath: true,
      selectDirectory: async () => "/fixture/backend",
      syncAppSettings: () => {
        facts.settingsSync++;
        historyFixture.notifySettingsChanged();
      },
      ...historyFixture.platform,
    }}
  >
    <ServiceProvider services={services}>
      <StoreProvider broadcastService={broadcast}>
        <TabStoreProvider>
          <LCodeIntlProvider initialLocale={params.has("english") ? "en-US" : "zh-CN"}>
            <TooltipProvider>
              {savedHistory ? (
                <SidebarOrganizationProvider isDesktop={params.has("desktop")}>
                  <SavedHistoryFixture services={services} content={Fixture} />
                </SidebarOrganizationProvider>
              ) : (
                <Fixture />
              )}
              <ConfirmDialogHost />
            </TooltipProvider>
          </LCodeIntlProvider>
        </TabStoreProvider>
      </StoreProvider>
    </ServiceProvider>
  </PlatformProvider>,
);
