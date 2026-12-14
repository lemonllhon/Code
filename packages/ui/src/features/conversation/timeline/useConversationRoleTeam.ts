import { useCallback, useEffect, useRef, useState } from "react";
import { LCODE_AGENT_PROVIDER, type AgentSummary } from "@lcode/shared";
import { buildSubagentMentionMarkdown } from "@/features/composer/mentions/mentionMarkdown.js";
import { shouldEnableWorkspaceRpc } from "@/features/app-shell/model/workspaceRpcAvailability.js";
import { useOptionalTabStoreApi } from "@/features/app-shell/store/TabStoreProvider.js";
import { setPendingSettingsSection } from "@/features/settings/shell/model/settingsNavigation.js";
import {
  SUBAGENTS_STATE_BROADCAST_CHANNEL,
  broadcastSubagentsChanged,
  getSubagentsContextKey,
  getSubagentsHostAuthority,
  useSubagentsContextStore,
} from "@/features/settings/plugins-mcp/store/subagentsContextStore.js";
import { useServices } from "@/shared/hooks/useServices.js";
import { toast } from "@/components/ui/toast.js";

const EMPTY_AGENTS: readonly AgentSummary[] = [];

export interface ConversationRoleMentionRequest {
  requestId: number;
  text: string;
  mode: "append-inline";
}

export function useConversationRoleTeam(params: {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  enabled: boolean;
  focused?: boolean;
}) {
  const { workspacePath, workspaceIdentity, remoteSessionId, enabled, focused = true } = params;
  const { subagentsService, broadcastService } = useServices();
  const tabStoreApi = useOptionalTabStoreApi();
  const workspaceRpcEnabled = shouldEnableWorkspaceRpc({
    workspaceIdentity,
    remoteSessionId,
  });
  const contextKey = getSubagentsContextKey(workspacePath, LCODE_AGENT_PROVIDER, workspaceIdentity);
  const snapshot = useSubagentsContextStore((store) => store.contexts[contextKey]);
  const initialize = useSubagentsContextStore((store) => store.initialize);
  const refresh = useSubagentsContextStore((store) => store.refresh);
  const setAutoRoleDelegation = useSubagentsContextStore((store) => store.setAutoRoleDelegation);

  const [togglingAutoDelegation, setTogglingAutoDelegation] = useState(false);
  const [mentionRequest, setMentionRequest] = useState<ConversationRoleMentionRequest | null>(null);
  const nextMentionRequestIdRef = useRef(1);

  useEffect(() => {
    if (!enabled || !workspacePath || !subagentsService || !workspaceRpcEnabled) return;
    void initialize(workspacePath, LCODE_AGENT_PROVIDER, subagentsService, workspaceIdentity);
  }, [
    enabled,
    initialize,
    subagentsService,
    workspaceIdentity,
    workspacePath,
    workspaceRpcEnabled,
  ]);

  // 订阅跨窗口与桌面↔手机 Web 的角色配置变更广播，保持不同窗格/客户端的自动分工与角色清单实时同步。
  useEffect(() => {
    if (
      !enabled ||
      !workspacePath ||
      !subagentsService ||
      !workspaceRpcEnabled ||
      !broadcastService
    ) {
      return;
    }
    const hostAuthority = getSubagentsHostAuthority(workspaceIdentity);
    const disposable = broadcastService.onMessage((message) => {
      if (message.channel !== SUBAGENTS_STATE_BROADCAST_CHANNEL) return;
      const payload = message.payload as { hostAuthority?: unknown } | null | undefined;
      if (typeof payload?.hostAuthority === "string" && payload.hostAuthority !== hostAuthority) {
        return;
      }
      void refresh(workspacePath, LCODE_AGENT_PROVIDER, subagentsService, workspaceIdentity);
    });
    return () => {
      disposable.dispose();
    };
  }, [
    broadcastService,
    enabled,
    refresh,
    subagentsService,
    workspaceIdentity,
    workspacePath,
    workspaceRpcEnabled,
  ]);

  // 切换工作区/只读态或窗格失焦时清理未消费的旧点名请求，防止切回后意外回放过期的 @角色名。
  useEffect(() => {
    if (!enabled || !focused) {
      setMentionRequest(null);
    }
  }, [enabled, focused, workspaceIdentity, workspacePath]);

  const handleToggleAutoDelegation = useCallback(
    async (nextEnabled: boolean) => {
      if (!subagentsService || !workspacePath || !workspaceRpcEnabled) return;
      setTogglingAutoDelegation(true);
      try {
        await setAutoRoleDelegation(
          workspacePath,
          LCODE_AGENT_PROVIDER,
          nextEnabled,
          subagentsService,
          workspaceIdentity,
        );
        broadcastSubagentsChanged(broadcastService, workspaceIdentity);
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error));
      } finally {
        setTogglingAutoDelegation(false);
      }
    },
    [
      broadcastService,
      setAutoRoleDelegation,
      subagentsService,
      workspaceIdentity,
      workspacePath,
      workspaceRpcEnabled,
    ],
  );

  const handleRetryLoad = useCallback(() => {
    if (!subagentsService || !workspacePath || !workspaceRpcEnabled) return;
    void refresh(workspacePath, LCODE_AGENT_PROVIDER, subagentsService, workspaceIdentity);
  }, [refresh, subagentsService, workspaceIdentity, workspacePath, workspaceRpcEnabled]);

  const handleMentionRole = useCallback((roleName: string) => {
    const requestId = Math.max(Date.now(), nextMentionRequestIdRef.current + 1);
    nextMentionRequestIdRef.current = requestId;
    setMentionRequest({
      requestId,
      text: `${buildSubagentMentionMarkdown(roleName)} `,
      mode: "append-inline",
    });
  }, []);

  const consumeMentionRequest = useCallback((requestId: number) => {
    setMentionRequest((current) => (current?.requestId === requestId ? null : current));
  }, []);

  const handleOpenRoleSettings = useCallback(() => {
    if (!tabStoreApi) return;
    setPendingSettingsSection("subagents");
    tabStoreApi.getState().openSettingsTab();
  }, [tabStoreApi]);

  const loading = enabled && workspaceRpcEnabled && (!snapshot || snapshot.loading);

  return {
    agents: enabled ? (snapshot?.agents ?? EMPTY_AGENTS) : EMPTY_AGENTS,
    autoRoleDelegation: snapshot?.autoRoleDelegation ?? true,
    loading,
    error: enabled ? (snapshot?.error ?? null) : null,
    togglingAutoDelegation,
    mentionRequest,
    consumeMentionRequest,
    onToggleAutoDelegation:
      enabled && subagentsService && workspaceRpcEnabled ? handleToggleAutoDelegation : undefined,
    onMentionRole: enabled ? handleMentionRole : undefined,
    onOpenRoleSettings: tabStoreApi ? handleOpenRoleSettings : undefined,
    onRetry: enabled && subagentsService && workspaceRpcEnabled ? handleRetryLoad : undefined,
  };
}
