import { useEffect, useState } from "react";

const COLD_WORKSPACE_PREWARM_SETTLE_MS = 200;

let initialWindowWorkspaceKey: string | null = null;
const settledColdWorkspaceKeys = new Set<string>();

/** 工作区连接被驱逐或执行空闲回收后清理热标记，下次重新切入时按冷态重新执行稳定防抖。 */
export function forgetSettledColdWorkspacePrewarm(workspaceKey: string): void {
  settledColdWorkspaceKeys.delete(workspaceKey);
  if (initialWindowWorkspaceKey === workspaceKey) {
    initialWindowWorkspaceKey = "__booted__";
  }
}

/**
 * 冷工作区激活预热稳定门禁。
 * 原因：连续关闭/删除多个未启动标签页或快速划过项目时，原先 0ms 触发 readWorkspacePresentation 与 createSession，
 * 会在 ~200ms 过渡期内链式拉起多个 ~220 MB 的 Agent 进程。
 * 修复依据：窗口首个工作区、已热工作区、打开已有会话或用户输入 `/` 时 0ms 立即放行；后续首次切入冷草稿工作区时等待 200ms 稳定期，
 * 期间切走或关标签则在定时器内直接取消，零进程拉起。
 */
export function useColdWorkspacePrewarmSettled(params: {
  workspaceKey: string;
  immediate: boolean;
}): boolean {
  const { workspaceKey, immediate } = params;
  const isImmediatelyReady = () => {
    if (immediate || settledColdWorkspaceKeys.has(workspaceKey)) {
      settledColdWorkspaceKeys.add(workspaceKey);
      if (initialWindowWorkspaceKey === null) initialWindowWorkspaceKey = workspaceKey;
      return true;
    }
    if (initialWindowWorkspaceKey === null) {
      initialWindowWorkspaceKey = workspaceKey;
      settledColdWorkspaceKeys.add(workspaceKey);
      return true;
    }
    return false;
  };

  const [readyKey, setReadyKey] = useState<string | null>(() =>
    isImmediatelyReady() ? workspaceKey : null,
  );

  useEffect(() => {
    if (isImmediatelyReady()) {
      setReadyKey(workspaceKey);
      return;
    }
    const timer = setTimeout(() => {
      settledColdWorkspaceKeys.add(workspaceKey);
      setReadyKey(workspaceKey);
    }, COLD_WORKSPACE_PREWARM_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [immediate, workspaceKey]);

  return readyKey === workspaceKey || settledColdWorkspaceKeys.has(workspaceKey);
}
