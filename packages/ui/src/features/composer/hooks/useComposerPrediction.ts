import { useCallback, useEffect, useRef, useState } from "react";
import { CancellationToken } from "@lcode/rpc";
import {
  isComposerPredictionText,
  COMPOSER_PREDICTION_QUERY_SOURCE,
  COMPOSER_PREDICTION_TIMEOUT_MS,
} from "@lcode/shared";
import type { ConversationSnapshot } from "@lcode/shared/lcode-protocol-v4";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useWorkspaceServicesResolution } from "@/shared/hooks/useWorkspaceServices.js";
import { composerPredictionBoundary } from "@/features/composer/core/composerPredictionPolicy.js";
import { logger } from "@/shared/lib/logger.js";

export function useComposerPrediction(input: {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  sessionId: string | null;
  snapshot: ConversationSnapshot | null;
  active: boolean;
  liveUpdate: boolean;
  hasDraft: boolean;
}) {
  const { settings } = useSettings();
  const resolution = useWorkspaceServicesResolution(
    input.workspacePath,
    input.remoteSessionId,
    input.workspaceIdentity,
  );
  const service = resolution.services.lcodeAgentService;
  const enabled = settings?.composerPredictionsEnabled === true;
  const scope = JSON.stringify([
    input.workspaceIdentity?.trim() || input.workspacePath,
    resolution.remoteSessionId,
    input.sessionId,
  ]);
  const boundary = composerPredictionBoundary(input.snapshot);
  const boundaryKey = boundary ? `${scope}\0${boundary}` : null;
  const phase = input.snapshot?.control.phase;
  const selection = input.snapshot?.config.modelSelection;
  // 根因：旧逻辑把「暂时隐藏灰字（如输入中、切窗、非 delta 快照同步）」和「永久清空本轮缓存」混在一起，
  // 导致用户键入别的内容再清空、或接受建议后删空时建议永久丢失且不再重发。
  // 现在分离「触发请求条件」与「同轮展示缓存」：仅开关关闭、切会话/工作区、进入新轮次或显式 Escape 才清空。
  const canRequest =
    enabled &&
    input.liveUpdate &&
    input.active &&
    !input.hasDraft &&
    resolution.rpcReady &&
    Boolean(selection && boundary);
  const [suggestion, setSuggestion] = useState<{
    scope: string;
    boundary: string;
    text: string;
  } | null>(null);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const previous = useRef({ scope, phase, boundary, active: input.active });
  const flight = useRef<AbortController | null>(null);
  const current = useRef({ enabled, scope, boundary, boundaryKey, dismissedKey });
  current.current = { enabled, scope, boundary, boundaryKey, dismissedKey };

  const clearCache = useCallback(() => {
    flight.current?.abort();
    flight.current = null;
    setSuggestion(null);
  }, []);

  const dismiss = useCallback(() => {
    flight.current?.abort();
    flight.current = null;
    setSuggestion(null);
    if (current.current.boundaryKey) {
      setDismissedKey(current.current.boundaryKey);
    }
  }, []);

  useEffect(() => {
    const last = previous.current;
    previous.current = { scope, phase, boundary, active: input.active };
    const scopeChanged = scope !== last.scope;
    const boundaryChanged = boundary !== last.boundary;
    if (!enabled || scopeChanged || !boundary) {
      clearCache();
      if (!enabled || scopeChanged || boundaryChanged) setDismissedKey(null);
      return;
    }
    if (boundaryChanged) {
      clearCache();
      setDismissedKey(null);
    }
    if (
      !canRequest ||
      !last.active ||
      last.phase !== "running" ||
      phase !== "completedSuccess" ||
      document.visibilityState !== "visible" ||
      !selection ||
      !input.sessionId ||
      !boundaryKey
    ) {
      return;
    }
    clearCache();
    const controller = new AbortController();
    flight.current = controller;
    const requestBoundaryKey = boundaryKey;
    void service
      .generateWorkspaceText(
        {
          workspacePath: input.workspacePath,
          ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
          ...(resolution.remoteSessionId ? { remoteSessionId: resolution.remoteSessionId } : {}),
          selection,
          composerPrediction: { sessionId: input.sessionId, boundaryMessageId: boundary },
          querySource: COMPOSER_PREDICTION_QUERY_SOURCE,
          requestTimeoutMs: COMPOSER_PREDICTION_TIMEOUT_MS + 5000,
        },
        CancellationToken.fromAbortSignal(controller.signal),
      )
      .then((result) => {
        if (
          controller.signal.aborted ||
          flight.current !== controller ||
          !current.current.enabled ||
          current.current.scope !== scope ||
          current.current.boundary !== boundary ||
          current.current.dismissedKey === requestBoundaryKey
        ) {
          return;
        }
        const text = result.text.trim();
        if (!result.toolCalls?.length && isComposerPredictionText(text)) {
          setSuggestion(text ? { scope, boundary, text } : null);
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          logger.debug("Composer prediction unavailable", {
            code: error instanceof Error ? error.name : "unknown",
          });
        }
      });
  }, [
    boundary,
    boundaryKey,
    canRequest,
    clearCache,
    enabled,
    input.active,
    input.sessionId,
    input.workspaceIdentity,
    input.workspacePath,
    phase,
    resolution.remoteSessionId,
    scope,
    selection,
    service,
  ]);

  useEffect(() => {
    return () => {
      clearCache();
    };
  }, [clearCache, scope, service]);

  const visible =
    enabled &&
    input.active &&
    !input.hasDraft &&
    Boolean(boundaryKey) &&
    dismissedKey !== boundaryKey &&
    suggestion?.scope === scope &&
    suggestion.boundary === boundary;

  return {
    text: visible && suggestion ? suggestion.text : "",
    dismiss,
  };
}
