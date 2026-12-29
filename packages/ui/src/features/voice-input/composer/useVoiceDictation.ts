import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type MutableRefObject,
} from "react";
import type { LexicalChatInputHandle } from "@/features/composer/LexicalChatInput.js";
import type { ComposerVoiceSelectionSnapshot } from "@/features/composer/voiceInsertion.js";
import { useOptionalTabStore } from "@/features/app-shell/store/TabStoreProvider.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import {
  useOptionalVoiceInputAdapter,
  useVoiceInputSupported,
} from "../model/VoiceInputAdapterContext.js";
import { createVoiceId, resolveVoicePrioritySummary } from "../model/voiceInputDefaults.js";
import { navigateToVoiceInputSettings } from "../model/voiceInputNavigation.js";
import { useVoiceInputStore } from "../model/voiceInputStore.js";
import type { VoiceDictationEvent } from "../model/voiceInputTypes.js";
import { useVoiceCapture } from "./useVoiceCapture.js";
import {
  IDLE_VOICE_DICTATION_SNAPSHOT as IDLE_SNAPSHOT,
  processVoiceAdapterEvent,
} from "./voiceDictationEventHandler.js";

export function useVoiceDictation({
  inputApiRef,
  workspaceKey,
  sessionId,
  draftRootScopeId,
  draftResetVersion,
  remoteSessionId,
  focused = true,
}: {
  inputApiRef: MutableRefObject<LexicalChatInputHandle | null>;
  workspaceKey: string;
  sessionId?: string | null;
  draftRootScopeId?: string;
  draftResetVersion: number;
  remoteSessionId?: string;
  focused?: boolean;
}) {
  const adapter = useOptionalVoiceInputAdapter();
  const supported = useVoiceInputSupported();
  const { settings } = useSettings();
  const enabled = supported && settings?.voiceInputEnabled === true;
  const activeTabId = useOptionalTabStore((state) => state.activeTabId);
  const openSettingsTab = useOptionalTabStore((state) => state.openSettingsTab);
  const channels = useVoiceInputStore((state) => state.channels);
  const localModels = useVoiceInputStore((state) => state.localModels);
  const dictation = useVoiceInputStore((state) => state.dictation);
  const patchDictation = useVoiceInputStore((state) => state.patchDictation);
  const resetDictation = useVoiceInputStore((state) => state.resetDictation);

  const targetKey = useMemo(
    () =>
      JSON.stringify([
        workspaceKey,
        remoteSessionId ?? "",
        sessionId ?? draftRootScopeId ?? "__draft__",
        draftResetVersion,
      ]),
    [draftRootScopeId, remoteSessionId, sessionId, workspaceKey, draftResetVersion],
  );
  const summary = useMemo(
    () => resolveVoicePrioritySummary(channels, localModels),
    [channels, localModels],
  );
  const isOwned = dictation.targetKey === targetKey && focused;
  const visibleState = isOwned ? dictation : { ...dictation, ...IDLE_SNAPSHOT };

  const activeAttemptRef = useRef<{
    attemptId: string;
    targetKey: string;
    draftResetVersion: number;
    snapshot: ComposerVoiceSelectionSnapshot | null;
    generation: number;
    lastSeq: number;
    committed: boolean;
    finishing: boolean;
  } | null>(null);
  const pendingFinalTextRef = useRef<string | null>(null);
  const { releaseCaptureResources, prepareCapture, finishCapture, beginCapture } =
    useVoiceCapture(activeAttemptRef);
  const openSettings = useCallback(() => {
    navigateToVoiceInputSettings(openSettingsTab);
  }, [openSettingsTab]);

  const cancel = useCallback(() => {
    const attempt = activeAttemptRef.current;
    activeAttemptRef.current = null;
    pendingFinalTextRef.current = null;
    releaseCaptureResources();
    if (attempt && adapter) void adapter.cancelDictation(attempt.attemptId).catch(() => undefined);
    resetDictation();
  }, [adapter, releaseCaptureResources, resetDictation]);

  const stop = useCallback(() => {
    const attempt = activeAttemptRef.current;
    if (attempt?.finishing) return;
    if (!attempt || !adapter || useVoiceInputStore.getState().dictation.phase === "connecting") {
      cancel();
      return;
    }
    attempt.finishing = true;
    patchDictation({ phase: "finalizing", audioLevel: 0 });
    // 完成时送出已采集的尾块并等待确认。取消则由 stop() 丢弃未发送帧。
    void finishCapture()
      .then(() => {
        if (activeAttemptRef.current !== attempt) return;
        return adapter.finishDictation(attempt.attemptId);
      })
      .catch(() => {
        if (activeAttemptRef.current?.attemptId !== attempt.attemptId) return;
        const interimText = useVoiceInputStore.getState().dictation.interimText;
        cancel();
        patchDictation({
          targetKey,
          phase: "error",
          errorCode: "timeout",
          interimText,
          canAdoptPreview: Boolean(interimText),
        });
      });
  }, [adapter, cancel, patchDictation, targetKey, finishCapture]);

  const commitFinalText = useCallback(
    (attemptId: string, finalText: string) => {
      const attempt = activeAttemptRef.current;
      if (!attempt || attempt.attemptId !== attemptId || attempt.committed) return;
      if (attempt.targetKey !== targetKey || attempt.draftResetVersion !== draftResetVersion) {
        cancel();
        return;
      }
      releaseCaptureResources();
      const editorApi = inputApiRef.current;
      if (!editorApi || !finalText) {
        activeAttemptRef.current = null;
        resetDictation();
        return;
      }
      if (editorApi.isComposing()) {
        pendingFinalTextRef.current = finalText;
        return;
      }
      attempt.committed = true;
      if (attempt.snapshot && editorApi.hasChangedSinceVoiceSnapshot(attempt.snapshot)) {
        patchDictation({
          phase: "conflict",
          finalText,
          audioLevel: 0,
          conflict: { attemptId, targetKey, text: finalText },
        });
        return;
      }
      editorApi.insertVoiceText(
        finalText,
        attempt.snapshot ? { mode: "snapshot", snapshot: attempt.snapshot } : { mode: "cursor" },
      );
      activeAttemptRef.current = null;
      pendingFinalTextRef.current = null;
      resetDictation();
    },
    [
      cancel,
      draftResetVersion,
      inputApiRef,
      patchDictation,
      releaseCaptureResources,
      resetDictation,
      targetKey,
    ],
  );

  const handleAdapterEvent = useCallback(
    (event: VoiceDictationEvent) => {
      processVoiceAdapterEvent({
        attempt: activeAttemptRef.current,
        event,
        currentInterimText: useVoiceInputStore.getState().dictation.interimText,
        onPatch: (patch) => {
          if (patch.phase === "recording") {
            if (activeAttemptRef.current?.finishing) return;
            beginCapture();
          }
          patchDictation(patch);
        },
        onCommitFinal: commitFinalText,
        onTerminate: () => {
          releaseCaptureResources();
          activeAttemptRef.current = null;
          pendingFinalTextRef.current = null;
        },
        onReset: resetDictation,
      });
    },
    [beginCapture, commitFinalText, patchDictation, releaseCaptureResources, resetDictation],
  );

  const start = useCallback(async () => {
    if (!enabled) return;
    const phase = useVoiceInputStore.getState().dictation.phase;
    if (phase !== "idle" && phase !== "error") return;
    if (!summary.effectivePrimary) {
      openSettings();
      return;
    }
    if (!adapter) {
      patchDictation({
        ...IDLE_SNAPSHOT,
        targetKey,
        phase: "error",
        channelId: summary.effectivePrimary.id,
        channelName: summary.effectivePrimary.name,
        isBatchOnly: false,
        elapsedSeconds: 0,
        audioLevel: 0,
        errorCode: "backend_unavailable",
      });
      return;
    }
    const attemptId = createVoiceId("dict");
    activeAttemptRef.current = {
      attemptId,
      targetKey,
      draftResetVersion,
      snapshot: inputApiRef.current?.captureVoiceSnapshot() ?? null,
      generation: 0,
      lastSeq: -1,
      committed: false,
      finishing: false,
    };
    patchDictation({
      ...IDLE_SNAPSHOT,
      attemptId,
      targetKey,
      phase: "connecting",
      channelId: summary.effectivePrimary.id,
      channelName: summary.effectivePrimary.name,
      isBatchOnly: summary.effectivePrimary.kind === "aiProvider",
      elapsedSeconds: 0,
      audioLevel: 0,
    });

    if (
      !(await prepareCapture(attemptId, adapter, stop)) ||
      activeAttemptRef.current?.attemptId !== attemptId
    )
      return;
    try {
      await adapter.startDictation({
        attemptId,
        targetKey,
        channels: summary.effectiveCandidates,
        onEvent: handleAdapterEvent,
      });
    } catch {
      if (activeAttemptRef.current?.attemptId !== attemptId) return;
      void adapter.cancelDictation(attemptId).catch(() => undefined);
      releaseCaptureResources();
      activeAttemptRef.current = null;
      patchDictation({
        phase: "error",
        errorCode: "network_error",
        errorMessage: null,
        canAdoptPreview: false,
      });
    }
  }, [
    adapter,
    enabled,
    draftResetVersion,
    handleAdapterEvent,
    inputApiRef,
    openSettings,
    patchDictation,
    releaseCaptureResources,
    stop,
    prepareCapture,
    summary.effectiveCandidates,
    summary.effectivePrimary,
    targetKey,
  ]);

  const handleMicClick = useCallback(() => {
    if (visibleState.phase === "recording" || visibleState.phase === "connecting") stop();
    else if (visibleState.phase !== "finalizing") void start();
  }, [start, stop, visibleState.phase]);

  const insertConflictAtCursor = useCallback(() => {
    if (!visibleState.conflict) return;
    inputApiRef.current?.insertVoiceText(visibleState.conflict.text, { mode: "cursor" });
    activeAttemptRef.current = null;
    pendingFinalTextRef.current = null;
    resetDictation();
  }, [inputApiRef, resetDictation, visibleState.conflict]);

  const discardConflict = useCallback(() => {
    activeAttemptRef.current = null;
    pendingFinalTextRef.current = null;
    resetDictation();
  }, [resetDictation]);

  const adoptPreview = useCallback(() => {
    if (!visibleState.interimText) return;
    inputApiRef.current?.insertVoiceText(visibleState.interimText, { mode: "cursor" });
    resetDictation();
  }, [inputApiRef, resetDictation, visibleState.interimText]);

  useLayoutEffect(() => {
    return () => {
      if (!activeAttemptRef.current) {
        if (focused && useVoiceInputStore.getState().dictation.targetKey === targetKey)
          resetDictation();
        return;
      }
      const id = activeAttemptRef.current.attemptId;
      activeAttemptRef.current = null;
      pendingFinalTextRef.current = null;
      releaseCaptureResources();
      void adapter?.cancelDictation(id).catch(() => undefined);
      resetDictation();
    };
  }, [
    activeTabId,
    adapter,
    draftResetVersion,
    focused,
    releaseCaptureResources,
    resetDictation,
    targetKey,
  ]);

  useEffect(() => {
    const onCompositionEnd = () => {
      const pending = pendingFinalTextRef.current;
      const attempt = activeAttemptRef.current;
      if (pending && attempt) {
        pendingFinalTextRef.current = null;
        window.requestAnimationFrame(() => commitFinalText(attempt.attemptId, pending));
      }
    };
    window.addEventListener("compositionend", onCompositionEnd);
    return () => window.removeEventListener("compositionend", onCompositionEnd);
  }, [commitFinalText]);

  const blocksSubmit =
    isOwned &&
    (visibleState.phase === "connecting" ||
      visibleState.phase === "recording" ||
      visibleState.phase === "finalizing" ||
      visibleState.phase === "conflict");

  useEffect(() => {
    if (!blocksSubmit) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener("pagehide", cancel);
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => {
      window.removeEventListener("pagehide", cancel);
      window.removeEventListener("keydown", onKeyDown, { capture: true });
    };
  }, [blocksSubmit, cancel]);

  // 关闭总开关时自动取消正在进行的听写，防止开关关闭后后台仍继续录音或回填。
  useEffect(() => {
    if (!enabled && activeAttemptRef.current) cancel();
  }, [enabled, cancel]);

  return {
    supported,
    enabled,
    state: visibleState,
    hasAvailableService: summary.effectivePrimary !== null,
    blocksSubmit,
    isActive:
      isOwned &&
      (visibleState.phase === "connecting" ||
        visibleState.phase === "recording" ||
        visibleState.phase === "finalizing"),
    handleMicClick,
    cancel,
    stop,
    insertConflictAtCursor,
    discardConflict,
    adoptPreview,
    openSettings,
    dismissError: resetDictation,
  };
}
