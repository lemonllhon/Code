import { memo, useCallback, useEffect, useMemo, useState } from "react";
import type { MessageFileLinkTarget } from "@/components/ai-elements/message.js";
import { MessageResponse } from "@/components/ai-elements/message.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import type { CodeViewerSource } from "@/lib/codeViewer.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@/lib/codePreviewSettings.js";
import { extractPlanToolCallContent } from "@/lib/planToolCall.js";
import type { PlanDetailSidePaneTab } from "@/lib/workspaceSidePane.js";
import { useLCodeStoreWithDefault } from "@/store/StoreProvider.js";
import type { SessionLease } from "@/v4/sessionDataLayer.js";
import { toolCallRowToLegacyNode } from "@/v4/toolCallRowAdapter.js";
import { useConversationProjection } from "@/v4/useConversationProjection.js";
import { useV4Conversation, V4PaneConversationProvider } from "@/v4/V4ConversationContext.js";
import type { PaneWorkspaceScope } from "@/v4/paneLayoutStore.js";

const LivePlanSubscription = memo(function LivePlanSubscription({
  tab,
  onMarkdown,
}: {
  tab: PlanDetailSidePaneTab;
  onMarkdown: (markdown: string) => void;
}) {
  const { layer } = useV4Conversation();
  const [lease, setLease] = useState<SessionLease | null>(null);

  useEffect(() => {
    const nextLease = layer.acquire(tab.parentSessionId);
    setLease(nextLease);
    return () => nextLease.release();
  }, [layer, tab.parentSessionId]);
  const state = useConversationProjection(lease);

  const liveMarkdown = useMemo(() => {
    const row = state.snapshot?.rows.window.find(
      (candidate) => candidate.kind === "toolCall" && candidate.toolCallId === tab.toolCallId,
    );
    if (!row || row.kind !== "toolCall") return undefined;
    const node = toolCallRowToLegacyNode(row);
    return extractPlanToolCallContent(node.toolCall, tab.workspacePath).markdown;
  }, [state.snapshot, tab.toolCallId, tab.workspacePath]);

  useEffect(() => {
    if (liveMarkdown) onMarkdown(liveMarkdown);
  }, [liveMarkdown, onMarkdown]);
  return null;
});

export const PlanDetailSidePane = memo(function PlanDetailSidePane({
  tab,
  onOpenBrowserUrl,
  onOpenCodeViewer,
  onOpenFileLink,
}: {
  tab: PlanDetailSidePaneTab;
  onOpenBrowserUrl?: (url: string) => void;
  onOpenCodeViewer?: (source: CodeViewerSource) => void;
  onOpenFileLink?: (target: MessageFileLinkTarget) => void;
}) {
  const theme = useLCodeStoreWithDefault((state) => state.theme, "system");
  const codePreviewSettings = useLCodeStoreWithDefault(
    (state) => state.codePreviewSettings,
    DEFAULT_CODE_PREVIEW_SETTINGS,
  );
  const scope = useMemo<PaneWorkspaceScope>(
    () => ({
      workspacePath: tab.workspacePath,
      ...(tab.workspaceIdentity ? { workspaceIdentity: tab.workspaceIdentity } : {}),
      ...(tab.remoteSessionId ? { remoteSessionId: tab.remoteSessionId } : {}),
    }),
    [tab.remoteSessionId, tab.workspaceIdentity, tab.workspacePath],
  );
  const { services, remoteSessionId, rpcReady } = useWorkspaceServicesResolution(
    tab.workspacePath,
    tab.remoteSessionId,
    tab.workspaceIdentity,
  );
  const [lastLive, setLastLive] = useState<{ cardMarkdown: string; markdown: string }>();
  const rememberLiveMarkdown = useCallback(
    (markdown: string) => setLastLive({ cardMarkdown: tab.markdown, markdown }),
    [tab.markdown],
  );
  const markdown = lastLive?.cardMarkdown === tab.markdown ? lastLive.markdown : tab.markdown;
  const fileLinksEnabled = rpcReady && Boolean(onOpenCodeViewer || onOpenFileLink);

  return (
    <div
      data-plan-detail-tool-call-id={tab.toolCallId}
      className="h-full min-h-0 overflow-y-auto bg-background px-4 py-4"
    >
      {/* 远端附件重连时 provider 会暂停挂载。它只承载订阅，避免把已到手的正文一起隐藏。 */}
      <V4PaneConversationProvider scope={scope}>
        <LivePlanSubscription tab={tab} onMarkdown={rememberLiveMarkdown} />
      </V4PaneConversationProvider>
      <ServiceProvider services={services}>
        {/* Streamdown 不比较链接 renderer，文件动作恢复时只刷新 Markdown 子树，保留滚动容器。 */}
        <MessageResponse
          key={fileLinksEnabled ? "workspace-links" : "read-only"}
          className="mx-auto w-full max-w-4xl min-w-0 break-words text-foreground"
          workspacePath={tab.workspacePath}
          workspaceIdentity={tab.workspaceIdentity}
          workspaceRemoteSessionId={remoteSessionId ?? undefined}
          theme={theme}
          codePreviewSettings={codePreviewSettings}
          onOpenCodeViewer={fileLinksEnabled ? onOpenCodeViewer : undefined}
          onOpenFileLink={fileLinksEnabled ? onOpenFileLink : undefined}
          onOpenExternalUrl={onOpenBrowserUrl}
        >
          {markdown}
        </MessageResponse>
      </ServiceProvider>
    </div>
  );
});
