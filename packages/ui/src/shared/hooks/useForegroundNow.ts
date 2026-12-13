import { useEffect, useState } from "react";
import { useOwnerDocument } from "@/components/ui/owner-document.js";
import {
  getWindowVisualActivity,
  subscribeWindowVisualActivity,
} from "@/shared/lib/windowVisualActivity.js";

function resolveDocumentAndWindow(explicitDoc?: Document | null) {
  const doc = explicitDoc ?? (typeof document !== "undefined" ? document : undefined);
  const win = doc?.defaultView ?? (typeof window !== "undefined" ? window : undefined);
  return { doc, win };
}

/**
 * 订阅当前文档是否处于前台视觉活跃状态（未最小化/隐藏，且默认未失焦）。
 * 用于暂停纯展示性质的特效与秒级耗时时钟，不干扰 Agent 后台执行或网络订阅流。
 */
export function useWindowVisualActive(options?: {
  pauseOnBlur?: boolean;
  doc?: Document | null;
}): boolean {
  const ownerDoc = useOwnerDocument();
  const targetDoc = options?.doc ?? ownerDoc;
  const resolvePauseOnBlur = (doc: Document | undefined) => {
    if (options?.pauseOnBlur !== undefined) {
      return options.pauseOnBlur;
    }
    // 独立透明置顶桌宠窗口常驻无焦点，默认只随 document.hidden 暂停；主工作区则同时随失焦暂停。
    return doc?.documentElement?.dataset.lcodeSurface !== "desktop-pet";
  };
  const [active, setActive] = useState(() => {
    const { doc } = resolveDocumentAndWindow(targetDoc);
    const snapshot = getWindowVisualActivity(doc);
    return resolvePauseOnBlur(doc) ? snapshot.active : !snapshot.hidden;
  });

  useEffect(() => {
    const { doc, win } = resolveDocumentAndWindow(targetDoc);
    if (!doc || !win) {
      setActive(true);
      return;
    }
    const pauseOnBlur = resolvePauseOnBlur(doc);
    const sync = (state: { hidden: boolean; active: boolean }) => {
      const next = pauseOnBlur ? state.active : !state.hidden;
      setActive((current) => (current === next ? current : next));
    };
    sync(getWindowVisualActivity(doc));
    return subscribeWindowVisualActivity(doc, win, sync);
  }, [options?.pauseOnBlur, targetDoc]);

  return active;
}

/**
 * 唯一前景展示时钟 Hook：仅在 enabled 且窗口处于视觉活跃态时按 intervalMs 推进时间戳；
 * 默认窗口最小化或切到其他应用时停掉定时器，活跃会话执行耗时可显式传 pauseOnBlur: false 在失焦可见态保持推进；
 * 重新激活的瞬间立即同步 Date.now() 保证耗时无误差。
 */
export function useForegroundNow(
  enabled: boolean,
  intervalMs = 1000,
  options?: { pauseOnBlur?: boolean },
): number {
  const isWindowActive = useWindowVisualActive(options);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!enabled || !isWindowActive) {
      return;
    }

    setNow(Date.now());
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, intervalMs);

    return () => {
      window.clearInterval(timer);
    };
  }, [enabled, intervalMs, isWindowActive]);

  return now;
}
