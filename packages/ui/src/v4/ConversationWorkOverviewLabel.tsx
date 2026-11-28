import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import type { conversationWorkOverview } from "./conversationWorkOverview.js";

export function ConversationWorkOverviewLabel({
  overview,
  running,
}: {
  overview: ReturnType<typeof conversationWorkOverview>;
  running: boolean;
}) {
  const { intl } = useLCodeIntl();
  if (!overview) return null;
  const id =
    overview.status === "cancelled"
      ? "chat.history.toolCancelled"
      : overview.status === "error"
        ? "chat.history.toolFailed"
        : running && overview.status === "pendingApproval"
          ? "chat.history.toolApproval"
          : running && (overview.status === "running" || overview.status === "inputStreaming")
            ? "chat.history.toolRunning"
            : "chat.history.toolUsed";
  return (
    <span className="flex min-w-0 flex-col items-start text-ui-sm">
      <span className="max-w-full truncate">
        {intl.formatMessage({ id }, { name: overview.action })}
      </span>
      {overview.reportedExit && (
        <span className="max-w-full truncate text-[var(--color-warning)]">
          {intl.formatMessage({ id: "chat.history.reportedExit" }, overview.reportedExit)}
        </span>
      )}
      {overview.failure && (
        <span className="max-w-full truncate text-[var(--color-warning)]">
          {intl.formatMessage({ id: "chat.history.toolFailed" }, { name: overview.failure })}
        </span>
      )}
    </span>
  );
}
