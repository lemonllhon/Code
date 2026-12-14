import { useCallback, useEffect, useRef, useState } from "react";
import { LCODE_AGENT_PROVIDER, type AgentSummary } from "@lcode/shared";
import { buildSubagentMentionMarkdown } from "@/features/composer/mentions/mentionMarkdown.js";
import { useOptionalTabStoreApi } from "@/features/app-shell/store/TabStoreProvider.js";
import { setPendingSettingsSection } from "@/features/settings/shell/model/settingsNavigation.js";
import {
  getSubagentsContextKey,
  useSubagentsContextStore,
} from "@/features/settings/plugins-mcp/store/subagentsContextStore.js";
import { useServices } from "@/shared/hooks/useServices.js";
import { toast } from "@/components/ui/toast.js";

const EMPTY_AGENTS: readonly AgentSummary[] = [];

export interface ConversationRoleMentionRequest {
  requestId: number;
  text: string;
  mode: "append";
}

export function useConversationRoleTeam(params: {
  workspacePath: string;
  workspaceIdentity?: string;
  enabled: boolean;
  focused?: boolean;
}) {
  const { workspacePath, workspaceIdentity, enabled, focused = true } = params;
  const { subagentsService } = useServices();
  const tabStoreApi = useOptionalTabStoreApi();
  const contextKey = getSubagentsContextKey(workspacePath, LCODE_AGENT_PROVIDER, workspaceIdentity);
  const snapshot = useSubagentsContextStore((store) => store.contexts[contextKey]);
  const initialize = useSubagentsContextStore((store) => store.initialize);
  const setAutoRoleDelegation = useSubagentsContextStore((store) => store.setAutoRoleDelegation);

  const [togglingAutoDelegation, setTogglingAutoDelegation] = useState(false);
  const [mentionRequest, setMentionRequest] = useState<ConversationRoleMentionRequest | null>(null);
  const nextMentionRequestIdRef = useRef(1);

  useEffect(() => {
    if (!enabled || !workspacePath || !subagentsService) return;
    void initialize(workspacePath, LCODE_AGENT_PROVIDER, subagentsService, workspaceIdentity);
  }, [enabled, initialize, subagentsService, workspaceIdentity, workspacePath]);

  // 切换工作区/只读态或窗格失焦时清理未消费的旧点名请求，防止切回后意外回放过期的 @角色名。
  useEffect(() => {
    if (!enabled || !focused) {
      setMentionRequest(null);
    }
  }, [enabled, focused, workspaceIdentity, workspacePath]);

  const handleToggleAutoDelegation = useCallback(
    async (nextEnabled: boolean) => {
      if (!subagentsService || !workspacePath) return;
      setTogglingAutoDelegation(true);
      try {
        await setAutoRoleDelegation(
          workspacePath,
          LCODE_AGENT_PROVIDER,
          nextEnabled,
          subagentsService,
          workspaceIdentity,
        );
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error));
      } finally {
        setTogglingAutoDelegation(false);
      }
    },
    [setAutoRoleDelegation, subagentsService, workspaceIdentity, workspacePath],
  );

  const handleMentionRole = useCallback((roleName: string) => {
    const requestId = Math.max(Date.now(), nextMentionRequestIdRef.current + 1);
    nextMentionRequestIdRef.current = requestId;
    setMentionRequest({
      requestId,
      text: `${buildSubagentMentionMarkdown(roleName)} `,
      mode: "append",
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

  return {
    agents: enabled ? (snapshot?.agents ?? EMPTY_AGENTS) : EMPTY_AGENTS,
    autoRoleDelegation: snapshot?.autoRoleDelegation ?? true,
    togglingAutoDelegation,
    mentionRequest,
    consumeMentionRequest,
    onToggleAutoDelegation: enabled && subagentsService ? handleToggleAutoDelegation : undefined,
    onMentionRole: enabled ? handleMentionRole : undefined,
    onOpenRoleSettings: tabStoreApi ? handleOpenRoleSettings : undefined,
  };
}
