import { useEffect, useMemo, useRef, useState } from "react";
import { isRemoteWorkspaceIdentity } from "@lcode/shared";
import { useWorktreeLifecycleStore } from "@/features/worktree/store/worktreeLifecycleStore.js";
import { sidePaneTerminalSessionRegistry } from "@/features/terminal/sidePaneTerminalSessionRegistry.js";
import { expediteIdleWorkspaceReclaim } from "@/features/conversation/transport/workspaceConnectionRegistry.js";

export interface OpenWorkspaceTabIdentity {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

function isLocalWorkspaceTab(tab: OpenWorkspaceTabIdentity): boolean {
  if (tab.remoteSessionId?.trim()) return false;
  const identity = tab.workspaceIdentity?.trim();
  return !(identity && isRemoteWorkspaceIdentity(identity));
}

/**
 * 统一维护当前窗口仍存活的 workspace/worktree execution scope 集合，并在 tab 关闭或 worktree 删除时触发回收。
 */
export function useOpenWorkspaceExecutionKeys({
  workspaceTabs,
  workspaceKey,
  executionKey,
  executionReady,
}: {
  workspaceTabs: readonly OpenWorkspaceTabIdentity[];
  workspaceKey: string;
  executionKey: string;
  executionReady: boolean;
}): string[] {
  const [visitedExecutionScopes, setVisitedExecutionScopes] = useState<Record<string, string[]>>(
    {},
  );
  const retiredExecutionKeys = useWorktreeLifecycleStore((state) => state.retiredExecutionKeys);

  useEffect(() => {
    if (!executionReady || retiredExecutionKeys[executionKey]) return;
    setVisitedExecutionScopes((previous) =>
      previous[workspaceKey]?.includes(executionKey)
        ? previous
        : { ...previous, [workspaceKey]: [...(previous[workspaceKey] ?? []), executionKey] },
    );
  }, [executionKey, executionReady, retiredExecutionKeys, workspaceKey]);

  useEffect(() => {
    const retiredSet = new Set(Object.keys(retiredExecutionKeys));
    if (retiredSet.size === 0) return;
    // 原因：已删除 worktree 的 executionKey 若继续留在 visitedExecutionScopes，会让主项目仍打开时把已删 worktree 误判为存活，导致其终端 PTY 永不回收。
    // 修复依据：收到 worktree 退役通知后立即从各主项目的已访问 executionKey 列表中剔除。
    setVisitedExecutionScopes((previous) => {
      let changed = false;
      const next: Record<string, string[]> = {};
      for (const [ownerKey, scopes] of Object.entries(previous)) {
        if (retiredSet.has(ownerKey)) {
          changed = true;
          continue;
        }
        const filtered = scopes.filter((scopeKey) => !retiredSet.has(scopeKey));
        if (filtered.length !== scopes.length) {
          changed = true;
        }
        if (filtered.length > 0) {
          next[ownerKey] = filtered;
        } else if (scopes.length > 0) {
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }, [retiredExecutionKeys]);

  const previousLocalTabsRef = useRef<Map<string, OpenWorkspaceTabIdentity> | null>(null);
  useEffect(() => {
    const currentLocalTabs = new Map<string, OpenWorkspaceTabIdentity>();
    for (const tab of workspaceTabs) {
      if (!isLocalWorkspaceTab(tab)) continue;
      const key = tab.workspaceIdentity?.trim() || tab.workspacePath;
      if (key) currentLocalTabs.set(key, tab);
    }
    const previousLocalTabs = previousLocalTabsRef.current;
    previousLocalTabsRef.current = currentLocalTabs;
    if (!previousLocalTabs) return;
    // 原因：关闭本机 workspace tab 过去只释放前端租约进入 10 分钟保温，空闲项目仍占着 ~220 MB Agent 进程。
    // 修复依据：检测到本机 tab 从工作区标签栏移除时，立即通过 expediteIdleWorkspaceReclaim 跳过保温触发空闲回收探测。
    for (const [closedKey, closedTab] of previousLocalTabs) {
      if (currentLocalTabs.has(closedKey)) continue;
      expediteIdleWorkspaceReclaim({
        workspacePath: closedTab.workspacePath,
        ...(closedTab.workspaceIdentity ? { workspaceIdentity: closedTab.workspaceIdentity } : {}),
      });
    }
  }, [workspaceTabs]);

  const openWorkspaceKeys = useMemo(() => {
    const keys = workspaceTabs.map((tab) => tab.workspaceIdentity?.trim() || tab.workspacePath);
    return [
      ...new Set([
        ...keys,
        ...keys.flatMap((key) => visitedExecutionScopes[key] ?? []),
        ...(executionReady && !retiredExecutionKeys[executionKey] ? [executionKey] : []),
      ]),
    ];
  }, [executionKey, executionReady, retiredExecutionKeys, visitedExecutionScopes, workspaceTabs]);

  useEffect(() => {
    const retained = new Set(openWorkspaceKeys);
    sidePaneTerminalSessionRegistry.releaseByPredicate(
      (entry) => Boolean(entry.workspaceKey) && !retained.has(entry.workspaceKey),
    );
  }, [openWorkspaceKeys]);

  return openWorkspaceKeys;
}
