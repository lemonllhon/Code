import { useEffect, useRef } from "react";
import type { IPlatformService, TaskNotificationPayload } from "@lcode/shared";
import type { ConversationSnapshot } from "@lcode/shared/lcode-protocol-v4";
import { useServices } from "@/shared/hooks/useServices.js";
import type { IntlInstance } from "@/shared/i18n/index.js";
import { logger } from "@/shared/lib/logger.js";
import {
  collectPendingInteractionNotificationPayloads,
  collectTerminalTaskNotificationPayloads,
} from "@/features/conversation/model/taskNotificationOrchestrator.js";
import {
  acquireSessionsIndex,
  releaseSessionsIndex,
  type SessionsIndexScope,
} from "@/features/conversation/transport/sessionsIndexRegistry.js";
import type { SessionsIndexStore } from "@/features/conversation/transport/sessionsIndexStore.js";

type FormatMessage = IntlInstance["formatMessage"];
type TaskNotificationPlatform = Pick<IPlatformService, "showTaskNotification">;

interface WorkspaceTerminalTaskNotificationsParams {
  workspacePath: string;
  workspaceIdentity?: string;
  endpointKey?: string | null;
  enabled: boolean;
  rpcReady: boolean;
  platform: TaskNotificationPlatform | null | undefined;
  formatMessage: FormatMessage;
}

interface PendingInteractionTaskNotificationsParams {
  snapshot: ConversationSnapshot | null;
  enabled: boolean;
  platform: TaskNotificationPlatform | null | undefined;
  formatMessage: FormatMessage;
}

function trimOptional(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function showTaskNotification(
  platform: TaskNotificationPlatform,
  payload: TaskNotificationPayload,
): void {
  try {
    platform.showTaskNotification(payload);
  } catch (error) {
    logger.warn("[task-notification] 触发平台通知失败", {
      taskId: payload.taskId,
      status: payload.status,
      error,
    });
  }
}

// 直接比较同一订阅相邻的不可变索引，避免 React 批处理吞掉中间的等待状态。
// 首帧与换代快照只建立基线，不能把冷启动的历史成功当作刚刚完成的任务。
export function subscribeTerminalTaskNotifications(
  store: SessionsIndexStore,
  platform: TaskNotificationPlatform,
  formatMessage: FormatMessage,
): () => void {
  let current = store.getState();
  let hasBaseline = store.getStatus() === "live";
  return store.subscribe(() => {
    const previous = current;
    current = store.getState();
    if (store.getStatus() !== "live") {
      hasBaseline = false;
      return;
    }
    // 重连 ACK 可先于新快照抵达，此时 store 中仍是上次连接的旧引用。
    if (previous === current) return;
    const comparable =
      hasBaseline &&
      previous.workspaceId === current.workspaceId &&
      previous.logEpoch === current.logEpoch;
    hasBaseline = true;
    if (!comparable) return;
    const payloads = collectTerminalTaskNotificationPayloads({
      previousBySessionId: previous.sessions,
      sessions: current.sessions.values(),
      formatMessage,
    });
    for (const payload of payloads) showTaskNotification(platform, payload);
  });
}

export function useWorkspaceTerminalTaskNotifications({
  workspacePath,
  workspaceIdentity: rawWorkspaceIdentity,
  endpointKey: rawEndpointKey,
  enabled,
  rpcReady,
  platform,
  formatMessage,
}: WorkspaceTerminalTaskNotificationsParams): void {
  const { lcodeAgentService } = useServices();
  const workspaceIdentity = trimOptional(rawWorkspaceIdentity);
  const endpointKey = trimOptional(rawEndpointKey);
  const workspaceKey = workspaceIdentity ?? workspacePath;

  useEffect(() => {
    if (!enabled || !rpcReady || !platform) {
      // App 壳在 remote attachment 就绪前会先挂载，旧通知 hook
      // 只看用户开关就订阅 sessions-index，从而越过 conversation 的 readiness gate
      // 访问断连代理。这里共用 workspace rpcReady；本地 workspace 始终为 true。
      return;
    }

    const registryScope: SessionsIndexScope = {
      workspaceKey,
      workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
      ...(endpointKey ? { endpointKey } : {}),
    };
    const store = acquireSessionsIndex(registryScope, lcodeAgentService);
    const unsubscribe = subscribeTerminalTaskNotifications(store, platform, formatMessage);

    return () => {
      unsubscribe();
      releaseSessionsIndex(registryScope, store);
    };
  }, [
    enabled,
    endpointKey,
    platform,
    rpcReady,
    formatMessage,
    workspaceIdentity,
    workspaceKey,
    workspacePath,
    lcodeAgentService,
  ]);
}

/**
 * 当前 conversation snapshot 的阻塞交互通知。
 *
 * 首个 snapshot 只作为基线，避免订阅历史/恢复 replayable snapshot 时重放旧权限弹窗通知；
 * 后续新增 interactionId 才发通知，重复 pending 不会刷屏。
 */
export function usePendingInteractionTaskNotifications({
  snapshot,
  enabled,
  platform,
  formatMessage,
}: PendingInteractionTaskNotificationsParams): void {
  const seenRef = useRef<{ sessionId: string; seenRequestIds: Set<string> } | null>(null);

  useEffect(() => {
    if (!enabled || !snapshot) {
      seenRef.current = null;
      return;
    }

    const currentRequestIds = snapshot.pendingInteractions.map(
      (interaction) => interaction.interactionId,
    );
    const currentSeen = seenRef.current;
    if (!currentSeen || currentSeen.sessionId !== snapshot.sessionId) {
      seenRef.current = {
        sessionId: snapshot.sessionId,
        seenRequestIds: new Set(currentRequestIds),
      };
      return;
    }

    if (platform) {
      const payloads = collectPendingInteractionNotificationPayloads({
        snapshot,
        seenRequestIds: currentSeen.seenRequestIds,
        formatMessage,
      });
      for (const payload of payloads) {
        showTaskNotification(platform, payload);
      }
    }

    for (const requestId of currentRequestIds) {
      currentSeen.seenRequestIds.add(requestId);
    }
  }, [enabled, formatMessage, platform, snapshot]);
}
