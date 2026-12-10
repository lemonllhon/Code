import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type {
  WorktreeCleanupResult,
  WorktreeCleanupRequest,
  WorktreeCleanupPlan,
} from "@lcode/shared";
import type { WorktreeContext } from "./ports.js";
import type { WorktreeScope } from "../contract.js";

export function createWorktreeRetention(
  { store }: WorktreeContext,
  archive: (id: string, requestId: string) => Promise<unknown>,
) {
  const lock = store.key("worktree-retention");
  const scopeKey = (scope: WorktreeScope) =>
    scope.workspaceIdentity?.trim() || resolve(scope.workspacePath);
  async function plan(
    params: WorktreeCleanupRequest,
    excludeId?: string,
  ): Promise<WorktreeCleanupPlan> {
    const settings = await store.getManagementSettings(params.scope);
    const bindings = (await store.listBindings())
      .filter(
        (binding) =>
          !["archived", "deleted"].includes(binding.status) &&
          (!params.scope ||
            scopeKey({
              workspacePath: binding.originalWorkspacePath,
              workspaceIdentity: binding.originalWorkspaceIdentity,
            }) === scopeKey(params.scope)),
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const eligible = bindings.filter((binding) => !binding.external && !binding.protected);
    const excess = eligible.slice(0, Math.max(0, eligible.length - settings.retainedCount));
    const skipped = bindings
      .filter((binding) => binding.protected || binding.external)
      .map((binding) => ({
        bindingId: binding.id,
        reason: binding.external ? "external" : "protected",
      }));
    const candidates: WorktreeCleanupPlan["candidates"] = [];
    for (const binding of excess) {
      if (binding.id === excludeId) continue;
      if (binding.status !== "ready" || binding.recovery?.issue)
        skipped.push({ bindingId: binding.id, reason: `Worktree is ${binding.status}` });
      else
        candidates.push({
          id: binding.id,
          displayName: binding.displayName ?? binding.branch,
          workspacePath: binding.originalWorkspacePath,
        });
    }
    return {
      token: store.key(
        JSON.stringify([
          params.scope,
          settings,
          bindings.map((b) => [b.id, b.status, b.updatedAt, b.protected, b.external, b.branch]),
        ]),
      ),
      candidates,
      skipped,
    };
  }
  async function cleanup(params?: WorktreeCleanupRequest, excludeId?: string, automatic = false) {
    return store.lock(lock, async () => {
      const result: WorktreeCleanupResult = { archivedIds: [], skipped: [] };
      // 旧无参数调用保留自动策略语义；显式预览确认允许关闭自动后手动清理。
      if (
        (automatic || !params) &&
        !(await store.getManagementSettings(params?.scope)).autoDeleteEnabled
      )
        return result;
      const preview = await plan(params ?? {}, excludeId);
      if (params && !automatic && params.planToken !== preview.token)
        throw new Error("Cleanup plan changed; preview again before confirming");
      result.skipped.push(...preview.skipped);
      for (const candidate of preview.candidates) {
        try {
          await archive(candidate.id, `retention:${randomUUID()}`);
          result.archivedIds.push(candidate.id);
        } catch (error) {
          result.skipped.push({
            bindingId: candidate.id,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return result;
    });
  }
  return {
    getManagementSettings: store.getManagementSettings,
    updateManagementSettings: (
      patch: Parameters<typeof store.updateManagementSettings>[0],
      scope?: WorktreeScope,
    ) => store.lock(lock, () => store.updateManagementSettings(patch, scope)),
    previewCleanup: (params: WorktreeCleanupRequest) => store.lock(lock, () => plan(params)),
    cleanup: (params?: WorktreeCleanupRequest) => cleanup(params),
    cleanupAutomatically: (scope: WorktreeScope, excludeId?: string) =>
      cleanup({ scope }, excludeId, true),
    setProtection: (params: { bindingId: string; protected: boolean }) =>
      store.lock(lock, () =>
        store.lock(params.bindingId, async () => {
          const binding = await store.readBinding(params.bindingId);
          if (!binding || binding.status === "deleted")
            throw new Error("Worktree binding not found");
          const next = {
            ...binding,
            protected: params.protected,
            updatedAt: new Date().toISOString(),
          };
          await store.saveBinding(next);
          return next;
        }),
      ),
  };
}
