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
import {
  composerPredictionBoundary,
  composerPredictionTurnKey,
  hasComposerPredictionTurnBlocker,
} from "@/features/composer/core/composerPredictionPolicy.js";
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
  const turnKey = composerPredictionTurnKey(input.snapshot);
  const turnBlocked = hasComposerPredictionTurnBlocker(input.snapshot);
  const boundary = composerPredictionBoundary(input.snapshot);
  const boundaryKey = boundary ? `${scope}\0${boundary}` : null;
  const phase = input.snapshot?.control.phase;
  const selection = input.snapshot?.config.modelSelection;
  const [documentVisible, setDocumentVisible] = useState(
    () => typeof document === "undefined" || document.visibilityState === "visible",
  );
  const [suggestion, setSuggestion] = useState<{
    scope: string;
    boundary: string;
    text: string;
  } | null>(null);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const previous = useRef({ scope, phase, turnKey });
  // 原因：旧逻辑要求 running→completedSuccess 单帧内同时满足窗口前台可见、子智能体已收口与 boundary 非空，
  // 用户切到后台等待长任务完成或后台子智能体晚一帧收口时，previous.phase 已被覆写导致永久漏触发，且 !boundary 瞬时抖动会误杀在途请求；
  // 修复依据：在可信在线完成跃迁（liveUpdate=true）时登记当前 (scope, turnKey) 的单次待触发资格，待窗口可见、面板激活且 boundary 就绪后触发一次。
  const pendingLiveTurn = useRef<{
    scope: string;
    turnKey: string;
    requestedBoundary: string | null;
  } | null>(null);
  const cachedTurn = useRef<{ scope: string; turnKey: string; boundary: string } | null>(null);
  const flight = useRef<AbortController | null>(null);
  const current = useRef({ enabled, scope, turnKey, boundary, boundaryKey, dismissedKey });
  current.current = { enabled, scope, turnKey, boundary, boundaryKey, dismissedKey };

  useEffect(() => {
    if (typeof document === "undefined") return;
    const syncVisibility = () => setDocumentVisible(document.visibilityState === "visible");
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => document.removeEventListener("visibilitychange", syncVisibility);
  }, []);

  const clearCache = useCallback(() => {
    flight.current?.abort();
    flight.current = null;
    cachedTurn.current = null;
    setSuggestion(null);
  }, []);

  const dismiss = useCallback(() => {
    flight.current?.abort();
    flight.current = null;
    cachedTurn.current = null;
    setSuggestion(null);
    if (current.current.boundaryKey) {
      setDismissedKey(current.current.boundaryKey);
    }
  }, []);

  useEffect(() => {
    const last = previous.current;
    previous.current = { scope, phase, turnKey };
    const scopeChanged = scope !== last.scope;
    const cachedChanged =
      cachedTurn.current !== null &&
      (cachedTurn.current.scope !== scope ||
        cachedTurn.current.turnKey !== turnKey ||
        (boundary !== null && cachedTurn.current.boundary !== boundary));

    if (!enabled || scopeChanged || phase !== "completedSuccess" || turnBlocked || !turnKey) {
      pendingLiveTurn.current = null;
      clearCache();
      if (!enabled || scopeChanged || phase !== "completedSuccess" || cachedChanged) {
        setDismissedKey(null);
      }
      return;
    }

    if (cachedChanged) {
      clearCache();
      setDismissedKey(null);
    }

    if (
      pendingLiveTurn.current &&
      (pendingLiveTurn.current.scope !== scope || pendingLiveTurn.current.turnKey !== turnKey)
    ) {
      pendingLiveTurn.current = null;
    }

    if (!scopeChanged && last.phase === "running" && phase === "completedSuccess") {
      pendingLiveTurn.current = input.liveUpdate
        ? { scope, turnKey, requestedBoundary: null }
        : null;
    }

    const pending = pendingLiveTurn.current;
    if (
      !pending ||
      pending.scope !== scope ||
      pending.turnKey !== turnKey ||
      !boundary ||
      !boundaryKey ||
      pending.requestedBoundary === boundary ||
      dismissedKey === boundaryKey ||
      !input.active ||
      input.hasDraft ||
      !documentVisible ||
      !resolution.rpcReady ||
      !selection ||
      !input.sessionId
    ) {
      return;
    }

    clearCache();
    pending.requestedBoundary = boundary;
    cachedTurn.current = { scope, turnKey, boundary };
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
          current.current.turnKey !== turnKey ||
          (current.current.boundary !== null && current.current.boundary !== boundary) ||
          current.current.dismissedKey === requestBoundaryKey
        ) {
          return;
        }
        flight.current = null;
        const text = result.text.trim();
        if (!result.toolCalls?.length && isComposerPredictionText(text)) {
          setSuggestion(text ? { scope, boundary, text } : null);
        }
      })
      .catch((error: unknown) => {
        if (flight.current === controller) {
          flight.current = null;
        }
        if (!controller.signal.aborted) {
          logger.debug("Composer prediction unavailable", {
            code: error instanceof Error ? error.name : "unknown",
          });
        }
      });
  }, [
    boundary,
    boundaryKey,
    clearCache,
    dismissedKey,
    documentVisible,
    enabled,
    input.active,
    input.hasDraft,
    input.liveUpdate,
    input.sessionId,
    input.workspaceIdentity,
    input.workspacePath,
    phase,
    resolution.remoteSessionId,
    resolution.rpcReady,
    scope,
    selection,
    service,
    turnBlocked,
    turnKey,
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
