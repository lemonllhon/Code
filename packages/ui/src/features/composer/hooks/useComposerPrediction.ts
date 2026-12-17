import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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

export interface ComposerPredictionControl {
  text: string;
  loading?: boolean;
  canRequest?: boolean;
  request?: () => boolean;
  dismiss?: () => void;
}

export function useComposerPrediction(input: {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  sessionId: string | null;
  snapshot: ConversationSnapshot | null;
  active: boolean;
  liveUpdate: boolean;
  hasDraft: boolean;
}): ComposerPredictionControl {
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
  const [manualLoading, setManualLoading] = useState<{
    scope: string;
    boundary: string;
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
  const flight = useRef<{
    controller: AbortController;
    scope: string;
    boundary: string;
  } | null>(null);
  const latest = {
    active: input.active,
    boundary,
    boundaryKey,
    dismissedKey,
    enabled,
    hasDraft: input.hasDraft,
    phase,
    remoteSessionId: resolution.remoteSessionId,
    rpcReady: resolution.rpcReady,
    scope,
    selection,
    service,
    sessionId: input.sessionId,
    suggestion,
    turnBlocked,
    turnKey,
    workspaceIdentity: input.workspaceIdentity,
    workspacePath: input.workspacePath,
  };
  const current = useRef(latest);
  current.current = latest;

  useEffect(() => {
    if (typeof document === "undefined") return;
    const syncVisibility = () => setDocumentVisible(document.visibilityState === "visible");
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => document.removeEventListener("visibilitychange", syncVisibility);
  }, []);

  const clearCache = useCallback(() => {
    flight.current?.controller.abort();
    flight.current = null;
    cachedTurn.current = null;
    setSuggestion(null);
    setManualLoading(null);
  }, []);

  const dismiss = useCallback(() => {
    flight.current?.controller.abort();
    flight.current = null;
    cachedTurn.current = null;
    setSuggestion(null);
    setManualLoading(null);
    if (current.current.boundaryKey) {
      current.current.dismissedKey = current.current.boundaryKey;
      setDismissedKey(current.current.boundaryKey);
    }
  }, []);

  const startRequest = useCallback(
    (mode: "auto" | "manual"): boolean => {
      const state = current.current;
      if (
        !state.enabled ||
        !state.active ||
        state.hasDraft ||
        state.turnBlocked ||
        state.phase !== "completedSuccess" ||
        !state.turnKey ||
        !state.boundary ||
        !state.boundaryKey ||
        !state.rpcReady ||
        !state.selection ||
        !state.sessionId
      ) {
        return false;
      }
      const {
        boundary: targetBoundary,
        boundaryKey: requestBoundaryKey,
        remoteSessionId,
        scope: targetScope,
        selection: targetSelection,
        service: targetService,
        sessionId: targetSessionId,
        turnKey: targetTurnKey,
        workspaceIdentity,
        workspacePath,
      } = state;

      if (mode === "manual") {
        // 同步更新 ref 与 state，防止快速/缓存响应在 React 下一帧提交前被旧 dismissedKey 误丢弃。
        current.current.dismissedKey = null;
        setDismissedKey(null);
        if (flight.current?.scope === targetScope && flight.current.boundary === targetBoundary) {
          setManualLoading({ scope: targetScope, boundary: targetBoundary });
          return true;
        }
      }
      clearCache();
      if (
        pendingLiveTurn.current?.scope === targetScope &&
        pendingLiveTurn.current.turnKey === targetTurnKey
      ) {
        pendingLiveTurn.current.requestedBoundary = targetBoundary;
      }
      if (mode === "manual") {
        setManualLoading({ scope: targetScope, boundary: targetBoundary });
      }

      cachedTurn.current = {
        scope: targetScope,
        turnKey: targetTurnKey,
        boundary: targetBoundary,
      };
      const controller = new AbortController();
      const activeFlight = { controller, scope: targetScope, boundary: targetBoundary };
      flight.current = activeFlight;
      const clearFlightLoading = () => {
        flight.current = null;
        setManualLoading((prev) =>
          prev?.scope === targetScope && prev.boundary === targetBoundary ? null : prev,
        );
      };
      void targetService
        .generateWorkspaceText(
          {
            workspacePath,
            ...(workspaceIdentity ? { workspaceIdentity } : {}),
            ...(remoteSessionId ? { remoteSessionId } : {}),
            selection: targetSelection,
            composerPrediction: {
              sessionId: targetSessionId,
              boundaryMessageId: targetBoundary,
              ...(mode === "manual" ? { trigger: "manual" as const } : {}),
            },
            querySource: COMPOSER_PREDICTION_QUERY_SOURCE,
            requestTimeoutMs: COMPOSER_PREDICTION_TIMEOUT_MS + 5000,
          },
          CancellationToken.fromAbortSignal(controller.signal),
        )
        .then((result) => {
          if (flight.current !== activeFlight) return;
          clearFlightLoading();
          if (
            controller.signal.aborted ||
            !current.current.enabled ||
            current.current.scope !== targetScope ||
            current.current.turnKey !== targetTurnKey ||
            (current.current.boundary !== null && current.current.boundary !== targetBoundary) ||
            current.current.dismissedKey === requestBoundaryKey
          ) {
            return;
          }
          const text = result.text.trim();
          if (!result.toolCalls?.length && isComposerPredictionText(text)) {
            setSuggestion(text ? { scope: targetScope, boundary: targetBoundary, text } : null);
          }
        })
        .catch((error: unknown) => {
          if (flight.current === activeFlight) clearFlightLoading();
          if (!controller.signal.aborted) {
            logger.debug("Composer prediction unavailable", {
              code: error instanceof Error ? error.name : "unknown",
            });
          }
        });
      return true;
    },
    [clearCache],
  );

  const request = useCallback((): boolean => {
    const state = current.current;
    const hasVisibleSuggestion =
      Boolean(state.boundaryKey) &&
      state.dismissedKey !== state.boundaryKey &&
      state.suggestion?.scope === state.scope &&
      state.suggestion.boundary === state.boundary &&
      state.suggestion.text.length > 0;
    if (hasVisibleSuggestion) return false;
    return startRequest("manual");
  }, [startRequest]);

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
        current.current.dismissedKey = null;
        setDismissedKey(null);
      }
      return;
    }

    if (cachedChanged) {
      clearCache();
      current.current.dismissedKey = null;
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

    startRequest("auto");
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
    phase,
    resolution.rpcReady,
    scope,
    selection,
    startRequest,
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

  const loading =
    enabled &&
    input.active &&
    !input.hasDraft &&
    Boolean(boundaryKey) &&
    dismissedKey !== boundaryKey &&
    !visible &&
    manualLoading?.scope === scope &&
    manualLoading.boundary === boundary;

  const canRequest =
    enabled &&
    input.active &&
    !input.hasDraft &&
    !turnBlocked &&
    phase === "completedSuccess" &&
    Boolean(turnKey) &&
    Boolean(boundary) &&
    Boolean(boundaryKey) &&
    resolution.rpcReady &&
    Boolean(selection) &&
    Boolean(input.sessionId);

  return useMemo(
    () => ({
      text: visible && suggestion ? suggestion.text : "",
      loading,
      canRequest,
      request,
      dismiss,
    }),
    [canRequest, dismiss, loading, request, suggestion, visible],
  );
}
