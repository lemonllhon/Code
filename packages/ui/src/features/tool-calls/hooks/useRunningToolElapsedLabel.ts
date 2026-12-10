import { useEffect, useRef, useState } from "react";
import { useWindowVisualActive } from "@/shared/hooks/useForegroundNow.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  resolveRunningToolElapsedProgress,
  TOOL_RUNNING_ELAPSED_THRESHOLD_MS,
} from "@/features/conversation/timeline/conversationToolLiveSummary.js";
import { formatConversationWorkDuration } from "@/features/conversation/timeline/conversationWorkDuration.js";

/**
 * 运行中单工具的轻量 1Hz 耗时文案 Hook：
 * - 运行不足 5 秒返回 null，避免短工具频繁跳字制造视觉噪音；
 * - 满 5 秒后按秒推进格式化时长，供折叠实时行与展开终端卡片复用；
 * - 使用 pauseOnBlur: false：仅在 document.hidden 或工具非运行态彻底停表，
 *   窗口失焦但仍在副屏/分屏可见时继续读秒，避免静默命令看起来像“假死”。
 */
export function useRunningToolElapsedLabel(options: {
  active: boolean;
  startedAt?: number;
  fallbackStartedAt?: number;
  thresholdMs?: number;
}): string | null {
  const { intl, locale } = useLCodeIntl();
  const isWindowVisible = useWindowVisualActive({ pauseOnBlur: false });
  const wasVisibleRef = useRef(isWindowVisible);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const thresholdMs = options.thresholdMs ?? TOOL_RUNNING_ELAPSED_THRESHOLD_MS;

  const progress = resolveRunningToolElapsedProgress({
    active: options.active,
    startedAt: options.startedAt,
    fallbackStartedAt: options.fallbackStartedAt,
    nowMs: Math.max(nowMs, Date.now()),
    thresholdMs,
  });

  useEffect(() => {
    if (!wasVisibleRef.current && isWindowVisible && options.active) {
      setNowMs(Date.now());
    }
    wasVisibleRef.current = isWindowVisible;
  }, [isWindowVisible, options.active]);

  useEffect(() => {
    if (!options.active || !isWindowVisible) {
      return undefined;
    }
    if (progress.waitMsUntilElapsed !== undefined) {
      const timer = setTimeout(() => setNowMs(Date.now()), progress.waitMsUntilElapsed + 20);
      return () => clearTimeout(timer);
    }
    if (!progress.showElapsed) {
      return undefined;
    }
    const timer = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [
    isWindowVisible,
    options.active,
    options.startedAt,
    options.fallbackStartedAt,
    progress.showElapsed,
    progress.waitMsUntilElapsed,
  ]);

  if (!progress.showElapsed) {
    return null;
  }
  return formatConversationWorkDuration(progress.elapsedMs, intl, locale);
}
