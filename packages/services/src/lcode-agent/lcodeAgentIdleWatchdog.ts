import { isRemoteWorkspaceIdentity, resolveWorkspaceKey } from "@lcode/shared";
import type { LCodeAgentWorkspaceTarget } from "./lcodeAgent.js";

const DEFAULT_UNLEASED_WORKSPACE_IDLE_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_PORT_DISCONNECT_RECONCILE_GRACE_MS = 3_000;

function isLocalTarget(target: LCodeAgentWorkspaceTarget): boolean {
  return !(target.workspaceIdentity && isRemoteWorkspaceIdentity(target.workspaceIdentity));
}

/**
 * Host 侧无活跃会话订阅路由的本地工作区兜底空闲巡检器。
 * 原因：主 chat processManager 原先仅依赖桌面 Renderer 的 workspaceConnectionRegistry 10 分钟定时器触发 releaseIdleWorkspace；
 * 手机远控 web-remote-replayable 跨项目访问后断连、旁路只读/设置调用冷启动、或 Renderer Ctrl+R 重载丢失旧 JS 定时器时，
 * 对应本地 Agent 会失去回收触发源而常驻至窗口关闭。
 * 修复依据：按本地 workspaceKey 统计活跃 conversation/* 订阅路由与最近访问时刻；零会话路由满保留期（或端口断开重连窗口后仍无路由）
 * 时自动调用既有 releaseIdleWorkspace（由 CLI workspace/readIdleState 权威判定是否空闲）。
 */
export function createLCodeAgentIdleWatchdog(options: {
  timeoutMs?: number;
  listLiveWorkspaces: () => LCodeAgentWorkspaceTarget[];
  releaseIdleWorkspace: (target: LCodeAgentWorkspaceTarget) => Promise<boolean>;
}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_UNLEASED_WORKSPACE_IDLE_TIMEOUT_MS;
  const conversationRoutesByWorkspaceKey = new Map<string, number>();
  const lastActivityAtByWorkspaceKey = new Map<string, number>();
  const idleTimersByWorkspaceKey = new Map<string, ReturnType<typeof setTimeout>>();
  const targetsByWorkspaceKey = new Map<string, LCodeAgentWorkspaceTarget>();
  let disconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  function clearTimer(workspaceKey: string): void {
    const timer = idleTimersByWorkspaceKey.get(workspaceKey);
    if (timer) {
      clearTimeout(timer);
      idleTimersByWorkspaceKey.delete(workspaceKey);
    }
  }

  function scheduleIfUnrouted(target: LCodeAgentWorkspaceTarget): void {
    if (disposed || !isLocalTarget(target)) return;
    const workspaceKey = resolveWorkspaceKey(target);
    targetsByWorkspaceKey.set(workspaceKey, target);
    if ((conversationRoutesByWorkspaceKey.get(workspaceKey) ?? 0) > 0) {
      clearTimer(workspaceKey);
      return;
    }
    clearTimer(workspaceKey);
    const timer = setTimeout(() => {
      idleTimersByWorkspaceKey.delete(workspaceKey);
      if (disposed || (conversationRoutesByWorkspaceKey.get(workspaceKey) ?? 0) > 0) return;
      const stillLive = options
        .listLiveWorkspaces()
        .some((item) => resolveWorkspaceKey(item) === workspaceKey);
      if (!stillLive) return;
      const latest = targetsByWorkspaceKey.get(workspaceKey) ?? target;
      void options.releaseIdleWorkspace(latest).catch(() => undefined);
    }, timeoutMs);
    timer.unref?.();
    idleTimersByWorkspaceKey.set(workspaceKey, timer);
  }

  return {
    noteWorkspaceActivity(target: LCodeAgentWorkspaceTarget): void {
      if (disposed || !isLocalTarget(target)) return;
      const workspaceKey = resolveWorkspaceKey(target);
      lastActivityAtByWorkspaceKey.set(workspaceKey, Date.now());
      scheduleIfUnrouted(target);
    },

    onRouteAdded(target: LCodeAgentWorkspaceTarget, topic: string): void {
      if (disposed || !topic.startsWith("conversation/") || !isLocalTarget(target)) return;
      const workspaceKey = resolveWorkspaceKey(target);
      targetsByWorkspaceKey.set(workspaceKey, target);
      lastActivityAtByWorkspaceKey.set(workspaceKey, Date.now());
      conversationRoutesByWorkspaceKey.set(
        workspaceKey,
        (conversationRoutesByWorkspaceKey.get(workspaceKey) ?? 0) + 1,
      );
      clearTimer(workspaceKey);
    },

    onRouteRemoved(workspaceKey: string, topic: string): void {
      if (disposed || !topic.startsWith("conversation/")) return;
      const next = (conversationRoutesByWorkspaceKey.get(workspaceKey) ?? 1) - 1;
      if (next <= 0) {
        conversationRoutesByWorkspaceKey.delete(workspaceKey);
        const target = targetsByWorkspaceKey.get(workspaceKey);
        if (target) scheduleIfUnrouted(target);
      } else {
        conversationRoutesByWorkspaceKey.set(workspaceKey, next);
      }
    },

    clearWorkspace(workspaceKey?: string): void {
      if (workspaceKey === undefined) {
        for (const key of idleTimersByWorkspaceKey.keys()) clearTimer(key);
        conversationRoutesByWorkspaceKey.clear();
        lastActivityAtByWorkspaceKey.clear();
        targetsByWorkspaceKey.clear();
        return;
      }
      clearTimer(workspaceKey);
      conversationRoutesByWorkspaceKey.delete(workspaceKey);
      lastActivityAtByWorkspaceKey.delete(workspaceKey);
      targetsByWorkspaceKey.delete(workspaceKey);
    },

    hasOtherLiveLocalWorkspace(excludedWorkspaceKey: string): boolean {
      return options
        .listLiveWorkspaces()
        .some(
          (target) => isLocalTarget(target) && resolveWorkspaceKey(target) !== excludedWorkspaceKey,
        );
    },

    reconcileAfterPortDisconnect(graceMs = DEFAULT_PORT_DISCONNECT_RECONCILE_GRACE_MS): void {
      if (disposed) return;
      const disconnectedAt = Date.now();
      if (disconnectTimer) clearTimeout(disconnectTimer);
      disconnectTimer = setTimeout(() => {
        disconnectTimer = null;
        if (disposed) return;
        for (const target of options.listLiveWorkspaces()) {
          if (!isLocalTarget(target)) continue;
          const workspaceKey = resolveWorkspaceKey(target);
          if ((conversationRoutesByWorkspaceKey.get(workspaceKey) ?? 0) > 0) continue;
          if ((lastActivityAtByWorkspaceKey.get(workspaceKey) ?? 0) > disconnectedAt) continue;
          clearTimer(workspaceKey);
          void options.releaseIdleWorkspace(target).catch(() => undefined);
        }
      }, graceMs);
      disconnectTimer.unref?.();
    },

    dispose(): void {
      disposed = true;
      if (disconnectTimer) {
        clearTimeout(disconnectTimer);
        disconnectTimer = null;
      }
      this.clearWorkspace();
    },
  };
}
