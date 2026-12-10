import type { ComponentProps } from "react";
import { Maximize2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { MessageResponse } from "@/features/conversation/markdown-elements/message.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { QuickConversationActivity } from "./QuickConversationActivity.js";
import type { QuickConversationScope } from "./quickConversationTasks.js";

type ReplyPresentation = Pick<
  ComponentProps<typeof MessageResponse>,
  "theme" | "codePreviewSettings" | "onOpenFileLink" | "onOpenCodeViewer"
>;
export interface QuickConversationPanelProps extends QuickConversationScope, ReplyPresentation {
  sessionId: string | null;
  title?: string;
  latestReply?: string;
  active: boolean;
  onReturn(): void;
  onSelectSession?: (sessionId: string) => void;
  onStartDraft?: () => void;
  setSlot: (element: HTMLDivElement | null) => void;
}

export function QuickConversationPanel({
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
  sessionId,
  title,
  latestReply,
  active,
  onReturn,
  onSelectSession,
  onStartDraft,
  setSlot,
  ...reply
}: QuickConversationPanelProps) {
  const { intl } = useLCodeIntl();
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-hidden">
      {/* 原来整窗滚动会让输入停在中间或被长内容推出视口；只让信息区伸缩并滚动。 */}
      <div
        data-testid="quick-conversation-content"
        className="min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto overscroll-contain"
      >
        <p className="min-w-0 break-all text-ui-sm text-foreground-subtle">
          <span className="block">
            {title || sessionId || intl.formatMessage({ id: "quickConversation.newConversation" })}
          </span>
          <span data-testid="quick-conversation-target">{workspacePath}</span>
          {remoteSessionId || workspaceIdentity ? (
            <span className="ml-2">{intl.formatMessage({ id: "quickConversation.remote" })}</span>
          ) : null}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            data-testid="quick-conversation-full"
            variant="outline"
            size="sm"
            className="gap-1"
            onClick={onReturn}
          >
            <Maximize2 className="size-3.5" />
            {intl.formatMessage({ id: "quickConversation.full" })}
          </Button>
          {onStartDraft ? (
            <Button variant="ghost" size="sm" className="gap-1" onClick={onStartDraft}>
              <Plus className="size-3.5" />
              {intl.formatMessage({ id: "quickConversation.newConversation" })}
            </Button>
          ) : null}
        </div>
        {active ? (
          <QuickConversationActivity
            scope={{ workspacePath, workspaceIdentity, remoteSessionId }}
            onSelectSession={onSelectSession}
          />
        ) : null}
        {latestReply ? (
          <section
            data-testid="quick-conversation-reply"
            aria-label={intl.formatMessage({ id: "quickConversation.reply" })}
            className="max-h-40 min-h-0 shrink-0 overflow-y-auto rounded-lg bg-surface p-2 text-ui-base"
          >
            <MessageResponse
              {...reply}
              workspacePath={workspacePath}
              workspaceIdentity={workspaceIdentity}
              workspaceRemoteSessionId={remoteSessionId}
              sessionId={sessionId ?? undefined}
            >
              {latestReply}
            </MessageResponse>
          </section>
        ) : null}
      </div>
      <div ref={setSlot} data-testid="quick-conversation-composer" className="min-w-0 shrink-0" />
    </div>
  );
}
