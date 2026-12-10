import { resolve } from "node:path";
import { isRemoteWorkspaceIdentity, localProjectPathKey } from "@lcode/shared";
import { createPreparationRecovery, createCancelledWorktreeResumer } from "./recovery.js";
import { createIndependentWorktrees } from "./independentWorktrees.js";
import { projectBindingHealth } from "./bindingHealth.js";
import type { IWorktreeHostService, WorktreeCommandRunner, WorktreeBinding } from "../contract.js";
import { createWorktreeEnvironmentUpgrade } from "./upgrade.js";
import type { CheckoutCoordinator } from "../nodeTypes.js";
import type { WorktreeContext } from "./ports.js";
import { createWorktreeLifecycle } from "./lifecycle.js";
import { createWorktreeArchive } from "./archive.js";
import { createWorktreeIntegration } from "./integration.js";
import { createWorktreePublication } from "./publication.js";
import { createWorktreeManagement } from "./management.js";
import { createServiceLogger } from "#src/foundation/logger/serviceLogger.js";
import { createOwnedBindings } from "./ownedBindings.js";
import { bindingKey } from "./bindingLookup.js";
import type { WorktreePreparationRequest } from "../ownedBindingContract.js";

export function createWorktreeApplication(
  context: WorktreeContext,
  options: {
    coordinator: CheckoutCoordinator;
    validate: WorktreeCommandRunner;
  },
): IWorktreeHostService {
  const lifecycle = createWorktreeLifecycle(context, options.coordinator);
  const archive = createWorktreeArchive(context, options.coordinator, lifecycle.ready);
  const management = createWorktreeManagement(context, archive.archiveAutomatically);
  const logger = createServiceLogger("worktree-management");
  const integration = createWorktreeIntegration(context, options.coordinator, options.validate);
  async function enforceRetention(
    scope: import("../contract.js").WorktreeScope,
    excludeId?: string,
  ) {
    try {
      const result = await management.cleanupAutomatically(scope, excludeId);
      if (result.archivedIds.length || result.skipped.length)
        logger.info(undefined, "Worktree retention completed", {
          archived: result.archivedIds.length,
          skipped: result.skipped.length,
        });
    } catch (error) {
      logger.warn(undefined, "Worktree retention failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  async function prepare(params: WorktreePreparationRequest) {
    const previous = await context.store.readBinding(
      params.resumeBindingId || bindingKey(context, params),
    );
    const binding = await lifecycle.prepare(params);
    // 已完成请求重放只是幂等读取，不因其重试触发新一轮自动归档。
    if (
      !params.parentBinding &&
      !params.cancel &&
      previous?.status !== "ready" &&
      binding.status === "ready"
    )
      await enforceRetention(params, binding.id);
    return binding;
  }
  async function projectHealth(bindings: WorktreeBinding[]) {
    const result: WorktreeBinding[] = [];
    // 大量保留树也要读真实健康状态，但不能一次启动全部 Git 子进程。
    const batchSize = 4;
    for (let index = 0; index < bindings.length; index += batchSize)
      result.push(
        ...(await Promise.all(
          bindings
            .slice(index, index + batchSize)
            .map((binding) => projectBindingHealth(binding, lifecycle.ready)),
        )),
      );
    return result;
  }
  return {
    async discoverLocalBindings(paths) {
      const known = new Set(paths.map((path) => localProjectPathKey(resolve(path))));
      // 路径型 recent 不能决定 checkout 身份。仅本机 owner 发现精确绑定，含已退役路径。
      const bindings = (await context.store.listBindings()).filter(
        (binding) =>
          !isRemoteWorkspaceIdentity(binding.originalWorkspaceIdentity?.trim() || "") &&
          !isRemoteWorkspaceIdentity(binding.workspaceIdentity?.trim() || "") &&
          [binding.originalWorkspacePath, binding.workspacePath].some((path) =>
            known.has(localProjectPathKey(resolve(path))),
          ),
      );
      return projectHealth(bindings);
    },
    getExecutionBinding: (scope) => context.store.findExecutionBinding(scope),
    resumePreparation: createCancelledWorktreeResumer(context, prepare),
    resolvePreparation: createPreparationRecovery(
      context,
      prepare,
      lifecycle.ready,
      async (binding) => {
        const writer = await options.coordinator.acquire({
          workspacePath: binding.checkoutPath,
          workspaceIdentity: binding.workspaceIdentity,
          ownerId: `repair-settlement:${binding.id}`,
          waitMs: 250,
        });
        await options.coordinator.release(writer);
      },
    ),
    ...createOwnedBindings(context, lifecycle.prepare, lifecycle.ready),
    ...management,
    ...createIndependentWorktrees(context, prepare, options.coordinator),
    async assertExecutionAdmission(scope) {
      await options.coordinator.assertAdmission?.(scope);
      const binding = await context.store.findExecutionBinding(scope);
      // 内存 stop 标记会随 Host 重启丢失；持久删除状态是阻止后台只读请求重新 spawn 的唯一事实。
      if (binding && ["deleting", "deleted", "archived"].includes(binding.status))
        throw new Error("release-blocked: worktree execution admission is fenced");
      if (binding?.ownerRef?.kind === "executionSet") await context.memberReuse?.assert(binding);
    },
    async assertFileWatchAdmission(path) {
      const binding = await context.store.findExecutionBinding(
        { workspacePath: path },
        "file-watch",
      );
      // 一次性关闭 watcher 后，迟到的 UI 请求会重新占用目录；必须在创建原生句柄前读持久 fence。
      if (binding && ["deleting", "deleted", "archiving", "archived"].includes(binding.status))
        throw new Error("release-blocked: worktree file watch admission is fenced");
    },
    upgradeRuntimeEnvironment: createWorktreeEnvironmentUpgrade(
      context,
      options.coordinator,
      lifecycle.ready,
    ),
    getCapabilities: async (params) => ({
      ...(await lifecycle.capability(params)),
      preparationDecisionsVersion: 1,
    }),
    prepare,
    getBinding: lifecycle.getBinding,
    async list(params) {
      const normalize = (path: string) =>
        process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
      const path = normalize(params.workspacePath);
      const identity = params.workspaceIdentity?.trim() || path;
      const matches = (workspacePath: string, workspaceIdentity?: string) =>
        normalize(workspacePath) === path &&
        (workspaceIdentity?.trim() || normalize(workspacePath)) === identity;
      const bindings = (await context.store.listBindings()).filter(
        (binding) =>
          binding.status !== "deleted" &&
          (matches(binding.originalWorkspacePath, binding.originalWorkspaceIdentity) ||
            matches(binding.workspacePath, binding.workspaceIdentity)),
      );
      return projectHealth(bindings);
    },
    integrate: integration.integrate,
    getIntegrationPreflight: integration.preflight,
    continueIntegration: integration.continueIntegration,
    getIntegration: (params) => context.store.readOperation(params.operationId),
    publishIntegration: createWorktreePublication(context, {
      ...options,
      read: integration.read,
      save: integration.save,
    }),
    archive: archive.archive,
    restore: archive.restore,
    acquireCheckout: (params) => options.coordinator.acquire(params),
    releaseCheckout: (params) => options.coordinator.release(params),
  };
}
