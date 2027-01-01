import type { ReactNode } from "react";
import { AlertCircle } from "lucide-react";
import type { FeedbackTicketStatus } from "@lcode/shared";
import { formatFeedbackStatusLabel, STATUS_META } from "./feedbackMeta.js";
import { cn } from "@/shared/lib/utils.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function StatusIndicator({
  status,
  withDot = true,
  children,
  className,
}: {
  status: FeedbackTicketStatus;
  withDot?: boolean;
  children?: ReactNode;
  className?: string;
}) {
  const meta = STATUS_META[status];
  const { intl } = useLCodeIntl();
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 text-ui-base font-medium",
        meta.className,
        className,
      )}
    >
      {withDot ? <span className={cn("size-1.5 rounded-full", meta.dot)} /> : null}
      {children ?? formatFeedbackStatusLabel(status, intl.formatMessage)}
    </span>
  );
}

export function FeedbackNotificationDot({
  className,
  ringClassName = "ring-background",
  size = "md",
  "data-testid": testId,
}: {
  className?: string;
  ringClassName?: string;
  size?: "sm" | "md";
  "data-testid"?: string;
}) {
  const dotSize = size === "sm" ? "size-1.5" : "size-2";
  return (
    <span
      data-testid={testId}
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inline-flex items-center justify-center",
        dotSize,
        className,
      )}
    >
      <span className="motion-safe:animate-ping absolute inline-flex size-full rounded-full bg-emerald-400 opacity-90" />
      <span
        className={cn(
          "relative inline-flex rounded-full bg-emerald-500 ring-[1.5px] shadow-[0_0_8px_rgba(16,185,129,0.9)]",
          dotSize,
          ringClassName,
        )}
      />
    </span>
  );
}

export function FeedbackErrorTip({ message }: { message: string }) {
  return (
    <div
      className="flex items-start gap-2 rounded-xl border border-red-500/25 bg-red-500/10 px-3 py-2 text-ui-base text-red-300"
      role="alert"
    >
      <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-red-400" />
      <span className="break-words leading-relaxed">{message}</span>
    </div>
  );
}
