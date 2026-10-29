import { useCallback, useEffect, useRef, useState } from "react";
import type {
  WorktreeManagementSettings,
  WorktreeCleanupResult,
  WorktreeCleanupPlan,
} from "@lcode/shared";
import { useServices } from "./useServices.js";
import { getErrorMessage } from "@/lib/errorMessage.js";
import { useWorktreeLifecycleStore } from "@/store/worktreeLifecycleStore.js";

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
  const [cleanupResult, setCleanupResult] = useState<WorktreeCleanupResult>();
  const [cleanupPlan, setCleanupPlan] = useState<WorktreeCleanupPlan>();
  const admission = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    let current = true;
    // 范围切换后不能拿旧项目的设置编辑新范围；等待该 scope 的服务事实。
    setSettings(null);
    setError(undefined);
    setCleanupPlan(undefined);
    setCleanupResult(undefined);
    void worktreeService
      ?.getManagementSettings(hostScope ? undefined : { workspacePath, workspaceIdentity })
      .then((value) => {
        if (current) setSettings(value);
      })
      .catch((reason) => {
        if (current) setError(getErrorMessage(reason));
      });
    return () => {
      current = false;
      live.current = false;
    };
  }, [worktreeService, workspacePath, workspaceIdentity, hostScope]);
  const perform = useCallback(
    async (action: () => Promise<void>) => {
      if (admission.current || !worktreeService) return false;
      admission.current = true;
      setPending(true);
      setError(undefined);
      try {
        await action();
        useWorktreeLifecycleStore.getState().invalidate(workspacePath, workspaceIdentity);
        return true;
      } catch (reason) {
        if (live.current) setError(getErrorMessage(reason));
        return false;
      } finally {
        admission.current = false;
        if (live.current) setPending(false);
      }
    },
    [worktreeService, workspacePath, workspaceIdentity],
  );
  return {
    settings,
    error,
    pending,
    cleanupResult,
    cleanupPlan,
    clearCleanupPlan: () => setCleanupPlan(undefined),
    save: (patch: Partial<WorktreeManagementSettings>) =>
      perform(async () => {
        const next = await worktreeService!.updateManagementSettings(
          patch,
          hostScope ? undefined : { workspacePath, workspaceIdentity },
        );
        if (live.current) setSettings(next);
        setCleanupPlan(undefined);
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
      perform(async () => {
        const result = await worktreeService!.previewCleanup({
          scope: hostScope ? undefined : { workspacePath, workspaceIdentity },
        });
        if (live.current) setCleanupPlan(result);
      }),
    cleanup: () =>
      perform(async () => {
        if (!cleanupPlan) return;
        const result = await worktreeService!.cleanup({
          scope: hostScope ? undefined : { workspacePath, workspaceIdentity },
          planToken: cleanupPlan.token,
        });
        if (live.current) {
          setCleanupResult(result);
          setCleanupPlan(undefined);
        }
      }),
  };
}
