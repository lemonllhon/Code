import { Button } from "@/components/ui/button.js";
import { Spinner } from "@/components/ui/spinner.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  buildSelectionSideChatKey,
  requestSelectionSideChatOpen,
  requestSelectionSideChatQuery,
} from "@/features/conversation/model/selectionSideChatRuntime.js";
import type { SelectionSideChatPendingTab } from "@/features/app-shell/model/workspaceSidePane.js";

export function SelectionSideChatPendingPane({ tab }: { tab: SelectionSideChatPendingTab }) {
  const { intl } = useLCodeIntl();
  const key = buildSelectionSideChatKey(tab.workspaceKey, tab.parentSessionId);
  return (
    <div
      className="flex h-full min-h-0 items-center justify-center p-4"
      data-testid="side-chat-creation"
      data-creation-status={tab.status}
      data-side-chat-command={tab.commandId}
    >
      <div className="flex max-w-sm flex-col items-center gap-3 text-center text-ui-base text-foreground-subtle">
        {tab.status === "creating" ? <Spinner aria-hidden="true" /> : null}
        <p role={tab.status === "failed" ? "alert" : "status"}>
          {intl.formatMessage({ id: `sidePane.creation.${tab.status}` })}
        </p>
        {tab.status !== "creating" ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (tab.status === "failed") requestSelectionSideChatOpen(key);
              else requestSelectionSideChatQuery(key);
            }}
          >
            {intl.formatMessage({
              id: tab.status === "failed" ? "common.retry" : "sidePane.creation.check",
            })}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
