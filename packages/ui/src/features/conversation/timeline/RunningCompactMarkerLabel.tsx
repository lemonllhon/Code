import { useEffect, useRef, useState } from "react";
import { LoaderIcon } from "lucide-react";
import type { SessionActivitySummary, TimelineMarkerRow } from "@lcode/shared/lcode-protocol-v4";
import { useWindowVisualActive } from "@/shared/hooks/useForegroundNow.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  resolveCompactingProgress,
  resolveSessionActivityDisplay,
} from "./conversationToolLiveSummary.js";
import { formatConversationWorkDuration } from "./conversationWorkDuration.js";
import { ConversationModelWait } from "./ConversationModelWait.js";

type CompactMarker = Extract<TimelineMarkerRow["marker"], { type: "compact" }>;

/**
 * 压缩分隔线标签：运行中不足 5 秒保持简洁原文，超过 5 秒按秒更新等待时长与上下文规模，
 * 避免同步压缩耗时较长时界面静止造成“卡死”错觉；组件卸载或状态结束时自动清理定时器。
 */
export function CompactTimelineMarkerLabel({
  marker,
  createdAt,
  sessionActivity,
  isOfficeMode,
}: {
  marker: CompactMarker;
  createdAt: number;
  sessionActivity?: SessionActivitySummary;
  isOfficeMode: boolean;
}) {
  const { intl } = useLCodeIntl();
  const automaticOptimization = isOfficeMode && marker.origin === "auto";
  if (marker.status === "running") {
    const startedAt =
      sessionActivity?.phase === "compacting" ? sessionActivity.startedAt : createdAt;
    const tokensBefore =
      marker.tokensBefore ??
      (sessionActivity?.phase === "compacting" ? sessionActivity.inputTokens : undefined);
    return (
      <RunningCompactMarkerLabel
        startedAt={startedAt}
        tokensBefore={tokensBefore}
        automaticOptimization={automaticOptimization}
      />
    );
  }
  const scope = automaticOptimization ? "chat.contextOptimization" : "chat.contextCompaction";
  const statusMessage =
    marker.status === "noop"
      ? "skipped"
      : marker.status === "cancelled"
        ? "interrupted"
        : marker.status === "failed"
          ? "failed"
          : marker.origin === "auto" && !automaticOptimization
            ? "completedAuto"
            : "completed";
  return <>{intl.formatMessage({ id: `${scope}.${statusMessage}` })}</>;
}

export function RunningCompactMarkerLabel({
  startedAt,
  tokensBefore,
  automaticOptimization,
}: {
  startedAt: number;
  tokensBefore?: number;
  automaticOptimization: boolean;
}) {
  const { intl, locale } = useLCodeIntl();
  // 活跃压缩的 1Hz 文本时钟仅在 document.hidden 时暂停；窗口失焦但仍可见（如分屏旁观）时继续读秒。
  const isWindowActive = useWindowVisualActive({ pauseOnBlur: false });
  const wasWindowActiveRef = useRef(isWindowActive);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const progress = resolveCompactingProgress({
    startedAt,
    inputTokens: tokensBefore,
    nowMs: Math.max(nowMs, Date.now()),
  });
  useEffect(() => {
    if (!wasWindowActiveRef.current && isWindowActive) {
      setNowMs(Date.now());
    }
    wasWindowActiveRef.current = isWindowActive;
  }, [isWindowActive]);
  useEffect(() => {
    if (!isWindowActive) {
      return;
    }
    if (progress.waitMsUntilProgress) {
      const timer = setTimeout(() => setNowMs(Date.now()), progress.waitMsUntilProgress + 20);
      return () => clearTimeout(timer);
    }
    const timer = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [isWindowActive, startedAt, tokensBefore, progress.waitMsUntilProgress]);

  if (!progress.showProgress) {
    return (
      <>
        {intl.formatMessage({
          id: automaticOptimization
            ? "chat.contextOptimization.started"
            : "chat.contextCompaction.started",
        })}
      </>
    );
  }
  const duration = formatConversationWorkDuration(progress.elapsedMs, intl, locale) ?? "";
  if (automaticOptimization) {
    return (
      <>{intl.formatMessage({ id: "chat.contextOptimization.startedWithElapsed" }, { duration })}</>
    );
  }
  return (
    <>
      {progress.formattedTokens
        ? intl.formatMessage(
            { id: "chat.contextCompaction.startedWithTokensAndElapsed" },
            { tokens: progress.formattedTokens, duration },
          )
        : intl.formatMessage({ id: "chat.contextCompaction.startedWithElapsed" }, { duration })}
    </>
  );
}

export function ConversationSessionActivityRow({ activity }: { activity: SessionActivitySummary }) {
  const { intl, locale } = useLCodeIntl();
  // 活跃等待模型/准备/压缩的 1Hz 文本时钟仅随 document.hidden 暂停，避免分屏/副屏失焦时计时器冻结造成假死错觉。
  const isWindowActive = useWindowVisualActive({ pauseOnBlur: false });
  const wasWindowActiveRef = useRef(isWindowActive);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const display = resolveSessionActivityDisplay(activity, Math.max(nowMs, Date.now()));
  useEffect(() => {
    if (!wasWindowActiveRef.current && isWindowActive) {
      setNowMs(Date.now());
    }
    wasWindowActiveRef.current = isWindowActive;
  }, [isWindowActive]);
  useEffect(() => {
    if (!isWindowActive) {
      return undefined;
    }
    if (display.waitMsUntilLongContext) {
      const timer = setTimeout(() => setNowMs(Date.now()), display.waitMsUntilLongContext + 20);
      return () => clearTimeout(timer);
    }
    if (display.tickIntervalMs) {
      const timer = setInterval(() => setNowMs(Date.now()), display.tickIntervalMs);
      return () => clearInterval(timer);
    }
    return undefined;
  }, [
    isWindowActive,
    activity.phase,
    activity.startedAt,
    activity.inputTokens,
    display.waitMsUntilLongContext,
    display.tickIntervalMs,
  ]);
  const duration =
    display.elapsedMs !== undefined
      ? formatConversationWorkDuration(display.elapsedMs, intl, locale)
      : null;
  const label = intl.formatMessage(
    { id: display.messageId },
    duration ? { ...display.values, duration } : display.values,
  );
  return (
    <div
      data-testid="conversation-live-activity-status"
      role="status"
      className="flex min-h-6 min-w-0 items-center gap-2 text-ui-base text-foreground-subtle"
    >
      <span className="flex size-4 shrink-0 items-center justify-center">
        <LoaderIcon aria-hidden="true" className="size-3.5 animate-spin text-foreground-subtle" />
      </span>
      {activity.phase === "waitingForModel" ? (
        <ConversationModelWait
          key={activity.startedAt}
          activity={activity}
          fallback={label}
          duration={duration}
          tokens={display.values?.tokens}
        />
      ) : (
        <span className="min-w-0 truncate tabular-nums">{label}</span>
      )}
    </div>
  );
}
