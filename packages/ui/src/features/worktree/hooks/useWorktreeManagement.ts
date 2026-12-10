import { useCallback, useEffect, useRef, useState } from "react";
import type {
  WorktreeManagementSettings,
  WorktreeCleanupResult,
  WorktreeCleanupPlan,
} from "@lcode/shared";
import { useServices } from "@/shared/hooks/useServices.js";
import { getErrorMessage } from "@/shared/lib/errorMessage.js";
import { useWorktreeLifecycleStore } from "@/features/worktree/store/worktreeLifecycleStore.js";

/** 组件按 scope 挂载；真实配置、名称与清理事实只有目标 Host 服务可以提交。 */
export function useWorktreeManagement(
  workspacePath: string,
  workspaceIdentity?: string,
  hostScope = false,
) {
  const { worktreeService } = useServices();
  const [settings, setSettings] = useState<WorktreeManagementSettings | null>(null);
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [loading, setLoading] = useState(false);
  const [cleanupResult, setCleanupResult] = useState<WorktreeCleanupResult>();
  const [cleanupPlan, setCleanupPlan] = useState<WorktreeCleanupPlan>();
  const admission = useRef(false);
  const scope = JSON.stringify([workspaceIdentity?.trim() || workspacePath, hostScope]);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const generation = useRef(0);
  const live = useRef(true);
  const refresh = useCallback(async () => {
    const token = ++generation.current;
    if (!worktreeService || (!hostScope && !workspacePath)) return;
    setLoading(true);
    setError(undefined);
    try {
      const value = await worktreeService.getManagementSettings(
        hostScope ? undefined : { workspacePath, workspaceIdentity },
      );
      if (live.current && currentScope.current === scope && token === generation.current)
        setSettings(value);
    } catch (reason) {
      if (live.current && currentScope.current === scope && token === generation.current)
        setError(getErrorMessage(reason));
    } finally {
      if (live.current && currentScope.current === scope && token === generation.current)
        setLoading(false);
    }
  }, [worktreeService, workspacePath, workspaceIdentity, hostScope, scope]);
  useEffect(() => {
    live.current = true;
    setSettings(null);
    setCleanupPlan(undefined);
    setCleanupResult(undefined);
    void refresh();
    return () => {
      live.current = false;
      generation.current++;
    };
  }, [refresh]);
  const perform = useCallback(
    async (action: (isCurrent: () => boolean) => Promise<void>) => {
      if (admission.current || !worktreeService) return false;
      admission.current = true;
      const token = ++generation.current;
      const ownScope = scope;
      const isCurrent = () =>
        live.current && currentScope.current === ownScope && generation.current === token;
      setLoading(false);
      setPending(true);
      setError(undefined);
      try {
        await action(isCurrent);
        useWorktreeLifecycleStore.getState().invalidate(workspacePath, workspaceIdentity);
        return true;
      } catch (reason) {
        if (isCurrent()) setError(getErrorMessage(reason));
        return false;
      } finally {
        admission.current = false;
        if (live.current) setPending(false);
      }
    },
    [worktreeService, workspacePath, workspaceIdentity, scope],
  );
  return {
    settings,
    error,
    pending,
    loading,
    refresh,
    cleanupResult,
    cleanupPlan,
    clearCleanupPlan: () => setCleanupPlan(undefined),
    save: (patch: Partial<WorktreeManagementSettings>) =>
      perform(async (isCurrent) => {
        const next = await worktreeService!.updateManagementSettings(
          patch,
          hostScope ? undefined : { workspacePath, workspaceIdentity },
        );
        // 原因：Host/project 切换时旧保存仍会完成；结果只能写回发起动作的范围。
        if (isCurrent()) {
          setSettings(next);
          setCleanupPlan(undefined);
        }
      }),
    rename: (bindingId: string, displayName: string) =>
      perform(async () => {
        await worktreeService!.rename({ bindingId, displayName });
      }),
    protect: (bindingId: string, value: boolean) =>
      perform(async () => {
        await worktreeService!.setProtection({ bindingId, protected: value });
      }),
    previewCleanup: () =>
      perform(async (isCurrent) => {
        const result = await worktreeService!.previewCleanup({
          scope: hostScope ? undefined : { workspacePath, workspaceIdentity },
        });
        if (isCurrent()) setCleanupPlan(result);
      }),
    cleanup: () =>
      perform(async (isCurrent) => {
        if (!cleanupPlan) return;
        const result = await worktreeService!.cleanup({
          scope: hostScope ? undefined : { workspacePath, workspaceIdentity },
          planToken: cleanupPlan.token,
        });
        if (isCurrent()) {
          setCleanupResult(result);
          setCleanupPlan(undefined);
        }
      }),
  };
}
