import {
  Brain,
  Wrench,
  LoaderCircle,
  MessageSquare,
  CircleCheck,
  CircleAlert,
  Hourglass,
} from "lucide-react";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { useNowTicker } from "@/components/workflow-graph/use-now-ticker.js";
import { formatConversationWorkDuration } from "@/v4/conversationWorkDuration.js";
import { resolveConversationTurnWorkDurationMs } from "@/v4/conversationTurnWorkSegments.js";
import type { PetSessionSummary } from "./currentSessionPetSummary.js";
import type { useDesktopPetDrag } from "@/hooks/useDesktopPetDrag.js";

export function PetTaskBubble({
  activity,
  name,
  shown,
  dragHandlers,
}: {
  activity: PetSessionSummary;
  name: string;
  shown: boolean;
  dragHandlers?: ReturnType<typeof useDesktopPetDrag>["handlers"];
}) {
  const { intl, locale } = useLCodeIntl();
  const { status, details } = activity;
  const running = status === "running";
  const turn = details?.turn;
  const now = useNowTicker(
    shown &&
      running &&
      turn !== undefined &&
      turn.activeMs === undefined &&
      turn.endedAt === undefined,
  );
  const elapsed = formatConversationWorkDuration(
    resolveConversationTurnWorkDurationMs(turn, { nowMs: now }, running),
    intl,
    locale,
  );
  const text = (key: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id: `petActivity.${key}` }, values);
  const title = details?.title || name;
  const stage = details?.stage ?? status;
  const label = text(`phase.${stage}`);
  const Icon =
    stage === "replying"
      ? MessageSquare
      : stage === "thinking"
        ? Brain
        : status === "needsInput"
          ? Hourglass
          : status === "error" || status === "offline"
            ? CircleAlert
            : status === "ready"
              ? CircleCheck
              : running
                ? LoaderCircle
                : MessageSquare;
  const plan = details?.plan;
  const percent = plan ? Math.round((plan.completed / plan.total) * 100) : undefined;
  const planLabel = plan
    ? text("plan", { completed: plan.completed, total: plan.total })
    : undefined;
  return (
    <section
      {...dragHandlers}
      data-testid="desktop-pet-bubble"
      className="desktop-pet-status pet-task-bubble flex min-h-0 w-full shrink cursor-grab flex-col gap-1 rounded-xl border border-icon-blue/40 bg-popover/95 p-2.5 text-ui-xs text-foreground shadow-sm [app-region:no-drag]"
      aria-label={text("label")}
    >
      <div className="shrink-0 truncate font-medium" title={title}>
        {title}
      </div>
      {details ? (
        <div className="flex shrink-0 items-center gap-1 overflow-hidden text-foreground-subtle">
          <span
            className="min-w-0 truncate"
            title={[details.provider, details.model].filter(Boolean).join(" · ")}
          >
            {[details.provider, details.model].filter(Boolean).join(" · ")}
          </span>
          {elapsed ? <span className="shrink-0 tabular-nums">· {elapsed}</span> : null}
          {details.visibleStepCount > 0 ? (
            <span className="shrink-0">· {text("steps", { count: details.visibleStepCount })}</span>
          ) : null}
        </div>
      ) : null}
      {details?.recent.length ? (
        <ul
          className="min-h-0 space-y-0.5 overflow-hidden text-foreground-subtle"
          aria-label={text("recent")}
        >
          {details.recent.map((item) => {
            const RowIcon = item.kind === "thinking" ? Brain : Wrench;
            const rowLabel =
              item.kind === "thinking"
                ? text(item.running && running ? "phase.thinking" : "thought")
                : [item.label, item.detail].filter(Boolean).join(" · ");
            return (
              <li key={item.key} className="flex min-w-0 items-center gap-1.5" title={rowLabel}>
                <RowIcon className="size-3 shrink-0" aria-hidden />
                <span className="truncate">{rowLabel}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
      <div
        className={`flex shrink-0 items-center gap-1.5 font-medium ${status === "needsInput" ? "text-warning" : running ? "text-icon-blue" : "text-foreground"}`}
        role="status"
        aria-live="off"
      >
        {/* 独立透明桌宠窗不进入主窗失焦态；避免用常驻 animate-spin 以高刷屏频率唤醒共享 GPU 合成。 */}
        <Icon
          className={`size-3.5 shrink-0 ${Icon === LoaderCircle ? "pet-task-spinner" : ""}`}
          aria-hidden
        />
        <span className="truncate">{label}</span>
      </div>
      {planLabel ? <span className="shrink-0 text-foreground-subtle">{planLabel}</span> : null}
      {plan || running ? (
        <div
          className="h-1 shrink-0 overflow-hidden rounded-full bg-foreground/10"
          role="progressbar"
          aria-label={planLabel ?? label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <div
            className={`h-full rounded-full bg-icon-blue ${plan ? "" : "pet-task-indeterminate"}`}
            style={{ width: plan ? `${percent}%` : "35%" }}
          />
        </div>
      ) : null}
    </section>
  );
}
