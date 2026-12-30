import { useCallback, useMemo } from "react";
import type { CommandAck, CommandPayloadMap } from "@lcode/shared/lcode-protocol-v4";
import { logger } from "@/shared/lib/logger.js";

type WorkCommand = "cancelBackgroundWork" | "stopSubagentAttempt";
type Dispatch = <C extends WorkCommand>(
  type: C,
  payload: CommandPayloadMap[C],
  sessionId: string,
) => Promise<Pick<CommandAck, "status" | "reasonCode">>;

export function useSessionWorkStop(
  dispatchCommand: Dispatch,
  sessionId: string | null,
  canStopAttempt: boolean,
) {
  const handleCancelBackgroundWork = useCallback(
    (workId: string) => {
      if (!sessionId) return;
      void dispatchCommand("cancelBackgroundWork", { workId }, sessionId).then((ack) => {
        if (ack.status !== "accepted" && ack.status !== "noop") {
          logger.warn(
            `[v4-pane] cancelBackgroundWork 被拒绝: ${ack.status} ${ack.reasonCode ?? ""}`,
          );
        }
      });
    },
    [dispatchCommand, sessionId],
  );

  const onStopSubagentAttempt = useMemo(() => {
    if (!canStopAttempt || !sessionId) return undefined;
    // 面板与时间线可同时呈现同一代任务，只合并尚未收到回执的请求，不缓存任务终态。
    const pending = new Map<string, Promise<void>>();
    return (workId: string, expectedAttempt: string): Promise<void> => {
      const key = JSON.stringify([workId, expectedAttempt]);
      const existing = pending.get(key);
      if (existing) return existing;
      const request = dispatchCommand("stopSubagentAttempt", { workId, expectedAttempt }, sessionId)
        .then((ack) => {
          if (ack.status !== "accepted") throw new Error(ack.reasonCode ?? ack.status);
        })
        .finally(() => pending.delete(key));
      pending.set(key, request);
      return request;
    };
  }, [canStopAttempt, dispatchCommand, sessionId]);

  return { handleCancelBackgroundWork, onStopSubagentAttempt };
}
