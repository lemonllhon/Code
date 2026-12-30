import { useRef, useState } from "react";
import { SquareIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export type StopSubagentAttempt = (workId: string, expectedAttempt: string) => Promise<void>;

interface AttemptProps {
  workId: string;
  expectedAttempt: string;
  title: string;
  onStopSubagentAttempt: StopSubagentAttempt;
  testId?: string;
}

function AttemptButton({
  workId,
  expectedAttempt,
  title,
  onStopSubagentAttempt,
  testId,
}: AttemptProps) {
  const { intl } = useLCodeIntl();
  const locked = useRef(false);
  const [state, setState] = useState<"idle" | "pending" | "accepted" | "failed">("idle");
  return (
    <span className="pointer-events-auto relative z-[2] inline-flex flex-col items-end">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="px-1.5 text-ui-xs pointer-coarse:min-h-11 pointer-coarse:min-w-11"
        data-testid={testId ?? `subagent-stop-${workId}`}
        disabled={state === "pending" || state === "accepted"}
        aria-busy={state === "pending"}
        aria-label={intl.formatMessage({ id: "chat.subagent.stopNamed" }, { title })}
        onClick={async (event) => {
          event.stopPropagation();
          if (locked.current) return;
          locked.current = true;
          setState("pending");
          try {
            await onStopSubagentAttempt(workId, expectedAttempt);
            setState("accepted");
          } catch {
            locked.current = false;
            setState("failed");
          }
        }}
      >
        <SquareIcon className="size-2.5 fill-current" aria-hidden />
        {intl.formatMessage({
          id:
            state === "pending"
              ? "chat.subagent.requestingStop"
              : state === "accepted"
                ? "chat.subagent.stopRequested"
                : "chat.statusPanel.runningStop",
        })}
      </Button>
      {state === "failed" && (
        <span role="alert" className="max-w-28 text-end text-ui-xs text-destructive">
          {intl.formatMessage({ id: "chat.subagent.stopUnconfirmed" })}
        </span>
      )}
    </span>
  );
}

export function SubagentStopButton({
  workId,
  expectedAttempt,
  title,
  onStopSubagentAttempt,
  testId,
}: {
  workId?: string;
  expectedAttempt?: string;
  title: string;
  onStopSubagentAttempt?: StopSubagentAttempt;
  testId?: string;
}) {
  if (!workId?.trim() || !expectedAttempt?.trim() || !onStopSubagentAttempt) return null;
  // 旧回执只更新旧按钮；同一行开始下一代时不得沿用它的锁或错误。
  return (
    <AttemptButton
      key={JSON.stringify([workId, expectedAttempt])}
      {...{ workId, expectedAttempt, title, onStopSubagentAttempt, testId }}
    />
  );
}
