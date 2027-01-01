import { useEffect } from "react";
import type { IFeedbackService } from "@lcode/services";
import { EMPTY_FEEDBACK_UNREAD_SUMMARY, useFeedbackStore } from "./feedbackStore.js";

const INITIAL_SYNC_DELAY_MS = 1_500;
const BACKGROUND_SYNC_INTERVAL_MS = 180_000;

/**
 * 订阅宿主反馈服务的未读动态事件，并在启动、定期、窗口回焦时触发低频后台同步。
 * 唯一状态所有者仍是宿主 IFeedbackService，此处只把结果镜像进 useFeedbackStore 供帮助菜单与弹窗渲染。
 */
export function useFeedbackUnreadSync(feedbackService?: IFeedbackService): void {
  useEffect(() => {
    const store = useFeedbackStore.getState();
    if (!feedbackService) {
      store.setUnreadSummary(EMPTY_FEEDBACK_UNREAD_SUMMARY);
      store.registerSyncHandler(null);
      return;
    }

    let disposed = false;

    const applyUnread = (summary: typeof EMPTY_FEEDBACK_UNREAD_SUMMARY) => {
      if (!disposed) {
        useFeedbackStore.getState().setUnreadSummary(summary);
      }
    };

    const runBackgroundSync = () => {
      if (disposed || typeof feedbackService.syncUpdates !== "function") return;
      void feedbackService
        .syncUpdates()
        .then(applyUnread)
        .catch(() => {});
    };

    store.registerSyncHandler(runBackgroundSync);

    const subscription =
      typeof feedbackService.onDidChangeUnread === "function"
        ? feedbackService.onDidChangeUnread(applyUnread)
        : null;

    if (typeof feedbackService.getUnreadSummary === "function") {
      void feedbackService
        .getUnreadSummary()
        .then(applyUnread)
        .catch(() => {});
    }

    const initialTimer = globalThis.setTimeout(runBackgroundSync, INITIAL_SYNC_DELAY_MS);
    const pollInterval = globalThis.setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      runBackgroundSync();
    }, BACKGROUND_SYNC_INTERVAL_MS);

    const handleFocus = () => {
      runBackgroundSync();
    };
    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        runBackgroundSync();
      }
    };

    if (typeof window !== "undefined") {
      window.addEventListener("focus", handleFocus);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    return () => {
      disposed = true;
      globalThis.clearTimeout(initialTimer);
      globalThis.clearInterval(pollInterval);
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", handleFocus);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      subscription?.dispose();
      const current = useFeedbackStore.getState();
      if (current.syncHandler === runBackgroundSync) {
        current.registerSyncHandler(null);
      }
    };
  }, [feedbackService]);
}
