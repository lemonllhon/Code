import type { IServiceAccessor, WorktreeBinding } from "@lcode/services";
import {
  DEFAULT_WORKTREE_MANAGEMENT_SETTINGS,
  executionSetSnapshotSchema,
  executionSetRepositoryViewsSchema,
  worktreeExecutionBindingSchema,
  projectContextForDefinition,
  type AppSettings,
  type ExecutionSetSnapshot,
  type WorktreeManagementSettings,
} from "@lcode/shared";

/** 多目录设置审阅夹具：真实 UI/hooks，隔离用户 checkout 与配置。 */
export function installWorktreeManagementAudit(
  services: IServiceAccessor,
  binding: WorktreeBinding,
  settings: AppSettings,
  calls: { method: string; params: unknown }[],
) {
  if (!new URLSearchParams(location.search).has("managementAudit")) return;
  const paths = ["/fixture/repo", "/fixture/api", "/fixture/edge"];
  settings.projectDefinitions = {
    version: 1,
    projects: [
      { id: "atlas", name: "Atlas suite", primaryFolderPath: paths[0]!, sourceFolderPaths: paths },
      {
        id: "edge",
        name: "Edge independent",
        primaryFolderPath: paths[2]!,
        sourceFolderPaths: [paths[2]!],
      },
      {
        id: "saved",
        name: "Saved project",
        primaryFolderPath: "/fixture/saved",
        sourceFolderPaths: ["/fixture/saved"],
      },
    ],
  };
  binding.displayName = "Renamed checkout";
  const bindings = [
    binding,
    ...paths.map((path, index) => ({
      ...binding,
      id: `${index + 4}`.repeat(32),
      taskId: undefined,
      originalWorkspacePath: path,
      repositoryRoot: path,
      commonDirectory: `${path}/.git`,
      checkoutPath: `${path}/.lcode/worktrees/task`,
      workspacePath: `${path}/.lcode/worktrees/task`,
      branch: `feature/member-${index}`,
      displayName: `Collaborative ${index}`,
      ownerRef: {
        kind: "executionSet" as const,
        executionSetId: "e".repeat(32),
        repositoryId: `${index + 1}`.repeat(32),
      },
      projectId: "atlas",
    })),
  ].map((item) => worktreeExecutionBindingSchema.parse(item));
  const controller = {
    failEmptyDeletion: false,
    failDeletion: false,
    holdDeletion: false,
    deletionCompleted: false,
    releaseDeletion: () => {},
    failSettings: new URLSearchParams(location.search).has("settingsReadFailure"),
    failPath: "",
    holdSettings: false,
    releaseSettings: () => {},
    holdSave: false,
    releaseSave: () => {},
    settings: new Map<string, WorktreeManagementSettings>(),
  };
  Object.assign(globalThis, { __worktreeManagementAudit: controller });
  let snapshot = executionSetSnapshotSchema.parse({
    version: 1,
    id: "e".repeat(32),
    name: "Atlas collaboration",
    preparationName: "Atlas collaboration",
    revision: 1,
    requestId: "prepare-atlas",
    fingerprint: "atlas",
    origin: { workspacePath: paths[0] },
    projectContext: projectContextForDefinition(settings.projectDefinitions.projects[0]!, {
      workspacePath: paths[0]!,
    }),
    status: "ready",
    repositories: bindings.slice(1).map((item, index) => ({
      id: `${index + 1}`.repeat(32),
      repositoryRoot: item.repositoryRoot,
      commonDirectory: item.commonDirectory,
      baseRef: "HEAD",
      memberIds: [`legacy-${index}`],
      status: "ready",
      bindingId: item.id,
    })),
    sessions: new URLSearchParams(location.search).has("multiChats")
      ? [
          { sessionId: "chat-first", operationId: "fixture-a", status: "attached" },
          { sessionId: "chat-second", operationId: "fixture-b", status: "attached" },
          { sessionId: "chat-released", operationId: "fixture-c", status: "released" },
        ]
      : [{ sessionId: "orphan", operationId: "fixture", status: "attached" }],
    ...(new URLSearchParams(location.search).has("multiChats")
      ? { archiveSessionIds: ["chat-released", "chat-archived"] }
      : {}),
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  });
  if (new URLSearchParams(location.search).has("deletingSet")) {
    snapshot = executionSetSnapshotSchema.parse({
      ...snapshot,
      status: "archived",
      revision: 5,
      deletion: { operationId: "original-delete", expectedRevision: 1, stopped: true },
      error: "fixture-missing-repository",
    });
    bindings[1]!.status = "deleted";
    bindings[2]!.status = "deleting";
  }
  const listeners = new Set<(snapshot: ExecutionSetSnapshot) => void>();
  let emptySet = new URLSearchParams(location.search).has("emptySet")
    ? executionSetSnapshotSchema.parse({
        ...snapshot,
        id: "f".repeat(32),
        name: "实现简单问候交互",
        repositories: [],
        sessions: [],
        status: "archived",
      })
    : undefined;
  const oldEmptySet = emptySet;
  Object.assign(controller, {
    replayEmptySet: () => {
      if (oldEmptySet) listeners.forEach((listener) => listener(structuredClone(oldEmptySet)));
    },
  });
  const publish = (status: ExecutionSetSnapshot["status"]) => {
    snapshot = { ...snapshot, status, revision: snapshot.revision + 1 };
    for (const item of bindings.slice(1))
      item.status = status === "archived" ? "archived" : "ready";
    listeners.forEach((listener) => listener(structuredClone(snapshot)));
    return structuredClone(snapshot);
  };
  services.projectExecutionSetService = {
    capabilities: async () => ({
      protocolVersion: 1,
      multiRepository: true,
      ...(new URLSearchParams(location.search).has("legacySetHost")
        ? {}
        : { emptyDeletion: true as const, deletion: true as const }),
    }),
    get: async () => structuredClone(snapshot),
    list: async (scope) =>
      scope.workspacePath === paths[0]
        ? structuredClone([
            ...(!snapshot.deletedAt ? [snapshot] : []),
            ...(emptySet && !emptySet.deletedAt ? [emptySet] : []),
          ])
        : scope.workspacePath === "/fixture/saved" &&
            new URLSearchParams(location.search).has("lateDeletion")
          ? [
              {
                ...structuredClone(snapshot),
                deletedAt: undefined,
                id: "9".repeat(32),
                name: "Saved workset",
                origin: { workspacePath: "/fixture/saved" },
                projectContext: projectContextForDefinition(
                  settings.projectDefinitions!.projects.find((project) => project.id === "saved")!,
                  { workspacePath: "/fixture/saved" },
                ),
                status: "archived",
                repositories: [],
                sessions: [],
              },
            ]
          : [],
    delete: async (request) => {
      calls.push({ method: "set.delete", params: request });
      if (controller.holdDeletion)
        await new Promise<void>((resolve) => {
          controller.releaseDeletion = () => {
            controller.holdDeletion = false;
            resolve();
          };
        });
      if (controller.failDeletion) throw new Error("fixture-set-delete-failed");
      if (
        request.workspacePath !== paths[0] ||
        request.executionSetId !== snapshot.id ||
        request.expectedRevision !== snapshot.revision
      )
        throw new Error("Set revision changed");
      snapshot = {
        ...snapshot,
        status: "archived",
        repositories: [],
        sessions: [],
        revision: snapshot.revision + 1,
        deletedAt: "now",
      };
      for (const item of bindings.slice(1)) item.status = "deleted";
      listeners.forEach((listener) => listener(structuredClone(snapshot)));
      controller.deletionCompleted = true;
    },
    deleteEmpty: async (request) => {
      calls.push({ method: "set.deleteEmpty", params: request });
      if (controller.failEmptyDeletion) throw new Error("fixture-empty-delete-failed");
      if (
        !emptySet ||
        request.executionSetId !== emptySet.id ||
        request.expectedRevision !== emptySet.revision
      )
        throw new Error("Empty set revision changed");
      emptySet = { ...emptySet, deletedAt: "now", revision: emptySet.revision + 1 };
      listeners.forEach((listener) => listener(structuredClone(emptySet!)));
    },
    bindings: async () =>
      executionSetRepositoryViewsSchema.parse(
        snapshot.repositories.map((repository) => ({
          repositoryId: repository.id,
          binding: structuredClone(bindings.find((item) => item.id === repository.bindingId)!),
        })),
      ),
    rename: async (request) => {
      calls.push({ method: "set.rename", params: request });
      snapshot.name = request.name;
      return publish(snapshot.status);
    },
    archive: async (request) => {
      calls.push({ method: "set.archive", params: request });
      return publish("archived");
    },
    restore: async (request) => {
      calls.push({ method: "set.restore", params: request });
      return publish("ready");
    },
    retry: async () => publish("ready"),
    onDidChange: (listener) => {
      listeners.add(listener);
      if (emptySet) queueMicrotask(() => listener(structuredClone(emptySet!)));
      return {
        dispose: () => {
          listeners.delete(listener);
        },
      };
    },
  };
  const defaults = (scope?: { workspacePath: string }) => ({
    ...DEFAULT_WORKTREE_MANAGEMENT_SETTINGS,
    retainedCount: scope ? 2 : 9,
  });
  const extraBindings = new URLSearchParams(location.search).has("longList")
    ? Array.from({ length: 35 }, (_, index) => ({
        ...binding,
        id: (index + 10).toString(16).padStart(32, "0"),
        taskId: undefined,
        displayName: `Retained checkout ${index}`,
        checkoutPath: `/fixture/worktrees/retained-${index}`,
        workspacePath: `/fixture/worktrees/retained-${index}`,
      }))
    : [];
  Object.assign(services.worktreeService!, {
    list: async (scope: { workspacePath: string }) => {
      calls.push({ method: "list", params: scope });
      if (scope.workspacePath === controller.failPath)
        throw new Error("fixture-member-unavailable");
      return structuredClone(
        [
          ...bindings,
          ...extraBindings,
          ...(new URLSearchParams(location.search).has("linkedFilters")
            ? [
                {
                  ...binding,
                  id: "9".repeat(32),
                  taskId: undefined,
                  originalWorkspacePath: "/fixture/saved",
                  repositoryRoot: "/fixture/saved",
                  commonDirectory: "/fixture/saved/.git",
                  checkoutPath: "/fixture/saved/.lcode/worktrees/saved",
                  workspacePath: "/fixture/saved/.lcode/worktrees/saved",
                  displayName: "Saved checkout",
                },
              ]
            : []),
        ].filter(
          (item) => item.originalWorkspacePath === scope.workspacePath && item.status !== "deleted",
        ),
      );
    },
    getBinding: async (scope: { bindingId?: string; taskId?: string }) => {
      calls.push({ method: "getBinding", params: scope });
      return structuredClone(
        bindings.find((item) =>
          scope.bindingId ? item.id === scope.bindingId : item.taskId === scope.taskId,
        ) ?? null,
      );
    },
    getManagementSettings: async (scope?: { workspacePath: string }) => {
      calls.push({ method: "getManagementSettings", params: scope });
      const value = structuredClone(
        controller.settings.get(scope?.workspacePath ?? "host") ?? defaults(scope),
      );
      if (controller.holdSettings)
        await new Promise<void>((resolve) => {
          controller.releaseSettings = resolve;
        });
      if (controller.failSettings) throw new Error("fixture-settings-unavailable");
      return value;
    },
    updateManagementSettings: async (
      patch: Partial<WorktreeManagementSettings>,
      scope?: { workspacePath: string },
    ) => {
      calls.push({ method: "updateManagementSettings", params: { patch, scope } });
      const key = scope?.workspacePath ?? "host";
      const next = { ...(controller.settings.get(key) ?? defaults(scope)), ...patch };
      controller.settings.set(key, next);
      if (controller.holdSave)
        await new Promise<void>((resolve) => {
          controller.releaseSave = resolve;
        });
      return structuredClone(next);
    },
  });
}
