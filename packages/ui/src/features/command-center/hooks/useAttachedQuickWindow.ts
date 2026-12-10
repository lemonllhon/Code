import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  QuickConversationWindowHandle,
  QuickConversationWindowState,
  QuickConversationWindowKind,
} from "@lcode/shared";
import { usePlatform } from "@/shared/hooks/usePlatform.js";
import { synchronizeToolWindowDocument } from "@/features/app-shell/side-pane/toolWindowDocument.js";
import { logger } from "@/shared/lib/logger.js";
import { DESKTOP_PET_WINDOW_SIZE } from "@lcode/shared";

export interface NativeSession {
  id: string;
  kind: QuickConversationWindowKind;
  handle: QuickConversationWindowHandle;
  document: Document;
  root: HTMLDivElement;
  targetKey: string;
  disposePresentation(): void;
}

export function useAttachedQuickWindow(options: {
  enabled: boolean;
  targetKey: string;
  id: string;
  kind: QuickConversationWindowKind;
  interactiveTargetId?: string;
  onHide(): void;
}) {
  const platform = usePlatform();
  const id = options.id;
  const [session, setSession] = useState<NativeSession | null>(null);
  const current = useRef<NativeSession | null>(null);
  const callbacks = useRef(options);
  callbacks.current = options;
  const [state, setState] = useState<QuickConversationWindowState | null>(null);
  const interactionHandle = useMemo(
    () =>
      options.interactiveTargetId
        ? session?.handle.bindPetTarget?.(options.interactiveTargetId)
        : undefined,
    [options.interactiveTargetId, session],
  );
  const interaction = useRef(interactionHandle);
  interaction.current = interactionHandle;
  const available = Boolean(
    platform.openQuickConversationWindow && platform.registerQuickConversationTarget,
  );
  const report = (error: unknown) => logger.warn("[quick-conversation] 原生窗口操作失败", error);
  const open = useCallback(() => {
    if (
      !platform.openQuickConversationWindow ||
      !callbacks.current.enabled ||
      callbacks.current.id !== id
    )
      return false;
    if (
      current.current?.id === id &&
      current.current.kind === options.kind &&
      current.current.targetKey === callbacks.current.targetKey
    )
      return true;
    try {
      const handle = platform.openQuickConversationWindow({
        id,
        kind: options.kind,
        width: options.kind === "pet" ? DESKTOP_PET_WINDOW_SIZE.width : 520,
        height: options.kind === "pet" ? DESKTOP_PET_WINDOW_SIZE.height : 680,
      });
      if (!handle) return false;
      const target = handle.document as Document;
      target.title = document.title;
      if (options.kind === "pet") target.documentElement.dataset.lcodeSurface = "desktop-pet";
      const disposeStyles = synchronizeToolWindowDocument(document, target, options.kind === "pet");
      const root = target.createElement("div");
      root.className = "h-full w-full min-w-0";
      target.body.append(root);
      // 旧子窗口的关闭意图不能通过可变回调隐藏刚切换到的新目标。
      const disposeClose = handle.onCloseRequested(() => {
        if (callbacks.current.id === id) callbacks.current.onHide();
      });
      const onKey = (event: KeyboardEvent) => {
        if (
          callbacks.current.id !== id ||
          event.key !== "Escape" ||
          event.defaultPrevented ||
          target.querySelector(
            '[data-slot="dialog-content"], [data-slot="popover-content"][data-state="open"]',
          )
        )
          return;
        event.preventDefault();
        event.stopImmediatePropagation();
        callbacks.current.onHide();
      };
      target.defaultView?.addEventListener("keydown", onKey);
      const next: NativeSession = {
        id,
        kind: options.kind,
        handle,
        document: target,
        root,
        targetKey: callbacks.current.targetKey,
        disposePresentation: () => {
          disposeClose();
          disposeStyles();
          target.defaultView?.removeEventListener("keydown", onKey);
          root.remove();
        },
      };
      current.current = next;
      setSession(next);
      setState(null);
      return true;
    } catch (error) {
      report(error);
      return false;
    }
  }, [id, platform, options.kind]);
  const show = useCallback(() => {
    const target = current.current;
    if (!target) return;
    void target.handle
      .show()
      .then((value) => {
        if (current.current === target) setState(value);
      })
      .catch(report);
  }, []);
  const hide = useCallback(() => {
    const target = current.current;
    if (target) void target.handle.hide().catch(report);
  }, []);
  const setAlwaysOnTop = useCallback((value: boolean) => {
    const target = current.current;
    if (target)
      void target.handle
        .setAlwaysOnTop(value)
        .then((next) => {
          if (current.current === target) setState(next);
        })
        .catch(report);
  }, []);
  const focusOwner = useCallback(() => {
    const handle = options.kind === "pet" ? interaction.current : current.current?.handle;
    void handle?.focusOwner().catch(report);
  }, [options.kind]);
  const showMenu = useCallback(async () => {
    const target = current.current;
    const handle = interaction.current;
    if (!target || !handle?.showMenu) return;
    try {
      const result = await handle.showMenu();
      if (current.current !== target || interaction.current !== handle) return;
      setState(result);
      return result.menuAction;
    } catch (error) {
      if (current.current === target && interaction.current === handle) report(error);
    }
  }, []);
  useEffect(
    () => () => {
      const target = current.current;
      if (!target) return;
      current.current = null;
      target.disposePresentation();
      setSession((value) => (value === target ? null : value));
      if (!target.document.defaultView?.closed)
        void target.handle
          .dispose()
          .catch((error) => logger.debug("[quick-conversation] owner 已回收原生窗口", error));
    },
    [id, options.kind, options.enabled],
  );
  return {
    available,
    session:
      options.enabled &&
      session?.id === id &&
      session.kind === options.kind &&
      session.targetKey === options.targetKey
        ? session
        : null,
    state,
    interactionHandle,
    open,
    show,
    hide,
    setAlwaysOnTop,
    focusOwner,
    showMenu,
  };
}
