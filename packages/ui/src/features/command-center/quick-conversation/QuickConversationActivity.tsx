import { useMemo } from "react";
import { Button } from "@/components/ui/button.js";
import { useGlobalTaskList } from "@/features/sidebar/hooks/useGlobalTaskList.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  quickConversationTaskStatus,
  selectQuickConversationTasks,
  type QuickConversationScope,
} from "./quickConversationTasks.js";

export function QuickConversationActivity({
  scope,
  onSelectSession,
}: {
  scope: QuickConversationScope;
  onSelectSession?: (sessionId: string) => void;
}) {
  const { intl } = useLCodeIntl();
  const workspaceTabs = useMemo(() => [scope], [scope]);
  const { items, loading, error, hasMore, refresh } = useGlobalTaskList({
    kind: "active",
    workspaceTabs,
    sortBy: "updated",
    searchQuery: "",
    expanded: false,
    collapsedLimit: 24,
  });
  const tasks = useMemo(() => selectQuickConversationTasks(items, scope), [items, scope]);
  return (
    <section
      data-testid="quick-conversation-activity"
      aria-label={intl.formatMessage({ id: "quickConversation.activity" })}
      className="min-h-0 space-y-2"
    >
      <p className="text-ui-sm text-foreground-subtle">
        {intl.formatMessage({ id: "quickConversation.activity" })}
      </p>
      {error ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 text-ui-sm text-destructive"
        >
          <span>{intl.formatMessage({ id: "quickConversation.loadFailed" })}</span>
          <Button variant="ghost" size="sm" onClick={() => void refresh()}>
            {intl.formatMessage({ id: "common.retry" })}
          </Button>
        </div>
      ) : loading ? (
        <p role="status" className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "quickConversation.loading" })}
        </p>
      ) : (
        <div className="max-h-36 overflow-y-auto overscroll-contain">
          {tasks.map((task) => {
            const status = quickConversationTaskStatus(task);
            return (
              <button
                key={task.taskId}
                type="button"
                data-testid={`quick-task-${task.taskId}`}
                disabled={!onSelectSession || status === "offline"}
                onClick={() => onSelectSession?.(task.taskId)}
                className="flex w-full min-w-0 items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left text-ui-sm hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-60"
              >
                <span className="min-w-0 truncate">{task.title || task.taskId}</span>
                <span data-status={status} className="shrink-0 text-foreground-subtle">
                  {intl.formatMessage({ id: `quickConversation.status.${status}` })}
                </span>
              </button>
            );
          })}
          {tasks.length === 0 ? (
            <p className="text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "quickConversation.empty" })}
            </p>
          ) : null}
          {hasMore ? (
            <p className="px-2 text-ui-xs text-foreground-subtlest">
              {intl.formatMessage({ id: "quickConversation.recentLimit" })}
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}
