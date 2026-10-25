import { useEffect, useMemo, useRef, useState } from "react";
import { usePlatform } from "./usePlatform.js";
import { useAttachedQuickWindow } from "./useAttachedQuickWindow.js";
import { logger } from "@/logger.js";
export function useQuickConversationWindow(options: {
  enabled: boolean;
  targetKey: string;
  onWake(): void;
  onHide(): void;
}) {
  const platform = usePlatform();
  const id = useMemo(() => crypto.randomUUID(), [options.targetKey, options.enabled]);
  const callbacks = useRef(options);
  callbacks.current = options;
  const [readyId, setReadyId] = useState<string>();
  const presentation = useAttachedQuickWindow({ ...options, id, kind: "chat" });
  useEffect(() => {
    if (!options.enabled || !platform.registerQuickConversationTarget) return;
    let disposed = false;
    const registration = platform.registerQuickConversationTarget(id, () =>
      callbacks.current.onWake(),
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
  }, [id, options.enabled, platform]);
  return { ...presentation, id, ready: options.enabled && readyId === id };
}
