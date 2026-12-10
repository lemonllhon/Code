import { useCallback, useEffect, useRef, useState } from "react";
import type { IPlatformService } from "@lcode/shared";
import {
  appendRemoteConnectionRuntimeLog,
  normalizeRemoteConnectionLogMessage,
  type RemoteConnectionLogEntry,
} from "@/features/remote-connection/hooks/useRemoteConnectionLogs.js";
import { resolveRemoteWorkspaceReconnectLogWorkspaceKeys } from "./reconnectingRemoteWorkspaceLogs.js";

const RECONNECT_RUNTIME_LOG_LIMIT = 50;

export function useReconnectingRemoteWorkspaceLogs({
  platform,
  reconnectingWorkspaceKeys,
  workspaceKeys,
  resolveWorkspaceTargetByKey,
  resolveWorkspaceRequestIdByKey,
}: {
  platform: IPlatformService;
  reconnectingWorkspaceKeys: string[];
  workspaceKeys?: string[];
  resolveWorkspaceTargetByKey: (
    workspaceKey: string,
  ) => import("@lcode/shared").RemoteWorkspaceSessionEntry["target"] | null;
  resolveWorkspaceRequestIdByKey?: (workspaceKey: string) => string | null;
}) {
  const reconnectingWorkspaceKeysRef = useRef<string[]>([]);
  const [logsByWorkspaceKey, setLogsByWorkspaceKey] = useState<
    Record<string, RemoteConnectionLogEntry[]>
  >({});

  useEffect(() => {
    reconnectingWorkspaceKeysRef.current = reconnectingWorkspaceKeys;
  }, [reconnectingWorkspaceKeys]);

  useEffect(() => {
    if (!workspaceKeys) return;
    // 失败结束不应清空刚收到的诊断；仅项目移除或下一次显式尝试时清理对应记录。
    const workspaceKeySet = new Set(workspaceKeys);
    setLogsByWorkspaceKey((current) => {
      const nextEntries = Object.entries(current).filter(([workspaceKey]) =>
        workspaceKeySet.has(workspaceKey),
      );
      if (nextEntries.length === Object.keys(current).length) {
        return current;
      }
      return Object.fromEntries(nextEntries);
    });
  }, [workspaceKeys]);

  useEffect(() => {
    const unsubscribe = platform.onRemoteConnectionLog((entry) => {
      const normalizedMessage = normalizeRemoteConnectionLogMessage(entry.message);
      if (!normalizedMessage) {
        return;
      }

      const reconnectingKeys = reconnectingWorkspaceKeysRef.current;
      if (reconnectingKeys.length === 0) {
        return;
      }

      const reconnectingEntries = reconnectingKeys.flatMap((workspaceKey) => {
        const target = resolveWorkspaceTargetByKey(workspaceKey);
        return target
          ? [
              {
                workspaceKey,
                requestId: resolveWorkspaceRequestIdByKey?.(workspaceKey) ?? undefined,
                target,
              },
            ]
          : [];
      });

      const matchedWorkspaceKeys = resolveRemoteWorkspaceReconnectLogWorkspaceKeys({
        runtimeLabel: entry.label,
        runtimeRequestId: entry.requestId,
        reconnectingEntries,
      });
      if (matchedWorkspaceKeys.length === 0) {
        return;
      }

      setLogsByWorkspaceKey((current) => {
        let next = current;
        for (const workspaceKey of matchedWorkspaceKeys) {
          const currentLogs = next[workspaceKey] ?? [];
          const nextLogs = appendRemoteConnectionRuntimeLog(currentLogs, {
            id: `${entry.label}-${entry.timestamp}-${currentLogs.length}`,
            level: entry.level,
            message: normalizedMessage,
            timestamp: entry.timestamp,
          }).slice(-RECONNECT_RUNTIME_LOG_LIMIT);
          if (next === current) {
            next = { ...current };
          }
          next[workspaceKey] = nextLogs;
        }
        return next;
      });
    });

    return unsubscribe;
  }, [platform, resolveWorkspaceRequestIdByKey, resolveWorkspaceTargetByKey]);

  const resetLogsForWorkspaceKey = useCallback((workspaceKey: string) => {
    setLogsByWorkspaceKey((current) => ({
      ...current,
      [workspaceKey]: [],
    }));
  }, []);

  return {
    logsByWorkspaceKey,
    resetLogsForWorkspaceKey,
  };
}
