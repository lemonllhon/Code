import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePlatform } from "@/shared/hooks/usePlatform.js";
import { useAttachedQuickWindow } from "./useAttachedQuickWindow.js";
import { logger } from "@/shared/lib/logger.js";
export function useQuickConversationWindow(options: {
  enabled: boolean;
  targetKey: string;
  petWindowId?: string;
  onWake(): void;
  onHide(): void;
}) {
  const platform = usePlatform();
  const id = useMemo(() => crypto.randomUUID(), [options.targetKey, options.enabled]);
  const callbacks = useRef({ ...options, id });
  callbacks.current = { ...options, id };
  const [readyId, setReadyId] = useState<string>();
  const presentation = useAttachedQuickWindow({ ...options, id, kind: "chat" });
  useLayoutEffect(() => {
    if (!options.enabled || !platform.registerQuickConversationTarget) return;
    let disposed = false;
    const registration = platform.registerQuickConversationTarget(
      id,
      () => {
        if (callbacks.current.id === id) callbacks.current.onWake();
      },
      options.petWindowId,
    );
    // 自动宠物必须等待 Main 的登记 ACK；不能靠延时假定异步 send 已处理。
    void registration.ready
      .then(() => {
        if (!disposed) setReadyId(id);
      })
      .catch((error) => logger.warn("[quick-conversation] 目标登记失败", error));
    return () => {
      disposed = true;
      void registration
        .dispose()
        .catch((error) => logger.debug("[quick-conversation] owner 已回收目标", error));
    };
  }, [id, options.enabled, options.petWindowId, platform]);
  return { ...presentation, id, ready: options.enabled && readyId === id };
}
