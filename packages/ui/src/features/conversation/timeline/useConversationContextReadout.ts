import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  isRemoteWorkspaceIdentity,
  type AgentSummary,
  type GitRepositorySummary,
  type LCodeSessionRunningSubagent,
  type PromptLibrary,
} from "@lcode/shared";
import type {
  CommandAck,
  CommandType,
  ConversationRow,
  ConversationSnapshot,
  ToolCallRow,
} from "@lcode/shared/lcode-protocol-v4";
import type { WorkflowTimelineDisplay } from "@/features/workflow/timeline/timeline-activity.js";
import {
  buildConversationStatusPanelModel,
  type ConversationStatusPanelModel,
} from "./conversationStatusPanelModel.js";
import { useOptionalTabStoreApi } from "@/features/app-shell/store/TabStoreProvider.js";
import { setPendingSettingsSection } from "@/features/settings/shell/model/settingsNavigation.js";
import {
  PROMPT_RULES_TARGET,
  useOpenPromptSettings,
} from "@/features/settings/prompts-memory/hooks/useOpenPromptSettings.js";
import { useIsOfficeMode } from "@/shared/hooks/useInterfaceMode.js";
import { useOptionalServices } from "@/shared/hooks/useServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { toast } from "@/components/ui/toast.js";
import {
  buildConversationContextReadoutModel,
  type ConversationContextReadoutModel,
  type MemoryRecallReadoutItem,
  type ProjectRuleReadoutItem,
} from "./conversationContextReadoutModel.js";
import {
  useConversationContextPreview,
  type ContextMemoryPreviewResult,
  type ContextRulePreviewResult,
} from "./useConversationContextPreview.js";
import {
  selectSessionOrchestrationProgress,
  type TurnOrchestrationProgress,
} from "./orchestrationProgressModel.js";

const EMPTY_PENDING_SET: ReadonlySet<string> = new Set();

export interface ConversationContextReadoutController {
  visible: boolean;
  readOnly: boolean;
  model: ConversationContextReadoutModel;
  pendingMuteFilenames: ReadonlySet<string>;
  onOpenModelPromptSettings?: (promptId?: string) => void;
  onOpenProjectRulesSettings?: () => void;
  onOpenMemorySettings?: () => void;
  onToggleMuteMemory?: (filename: string, nextMuted: boolean) => Promise<void>;
  loadRulePreview?: (rule: ProjectRuleReadoutItem) => Promise<ContextRulePreviewResult>;
  loadMemoryPreview?: (item: MemoryRecallReadoutItem) => Promise<ContextMemoryPreviewResult>;
}

export function useConversationContextReadout(params: {
  sessionId: string | null;
  snapshot: ConversationSnapshot | null | undefined;
  draftModel?: { provider?: string; model?: string } | null;
  promptLibrary: PromptLibrary | null | undefined;
  promptProjectKey: string;
  workspacePath: string;
  workspaceIdentity?: string;
  isRemoteWorkspace?: boolean;
  readOnly: boolean;
  selectionSideChat: boolean;
  dispatchCommand: (
    type: CommandType,
    payload: Record<string, unknown>,
    targetSessionId: string | null,
  ) => Promise<CommandAck>;
}): ConversationContextReadoutController {
  const {
    sessionId,
    snapshot,
    draftModel,
    promptLibrary,
    promptProjectKey,
    workspacePath,
    workspaceIdentity,
    isRemoteWorkspace = false,
    readOnly,
    selectionSideChat,
    dispatchCommand,
  } = params;
  const isOfficeMode = useIsOfficeMode();
  const services = useOptionalServices();
  const { intl } = useLCodeIntl();
  const tabStoreApi = useOptionalTabStoreApi();
  const openPromptSettings = useOpenPromptSettings();
  const resolvedRemoteWorkspace = Boolean(
    isRemoteWorkspace ||
    (workspaceIdentity?.trim() && isRemoteWorkspaceIdentity(workspaceIdentity.trim())),
  );
  const { loadRulePreview, loadMemoryPreview } = useConversationContextPreview({
    sessionId,
    workspacePath,
    workspaceIdentity,
    isRemoteWorkspace: resolvedRemoteWorkspace,
    fileService: services?.fileService,
    memoryService: services?.memoryService,
  });
  const [pendingMuteFilenames, setPendingMuteFilenames] =
    useState<ReadonlySet<string>>(EMPTY_PENDING_SET);

  useEffect(() => {
    setPendingMuteFilenames(EMPTY_PENDING_SET);
  }, [sessionId]);

  const currentModelSelection = useMemo(() => {
    if (draftModel?.provider && draftModel?.model) {
      return { providerId: draftModel.provider, modelId: draftModel.model };
    }
    const config = snapshot?.config;
    if (config?.modelSelection?.providerId && config.modelSelection.modelId) {
      return {
        providerId: config.modelSelection.providerId,
        modelId: config.modelSelection.modelId,
      };
    }
    if (config?.provider && config?.model) {
      return { providerId: config.provider, modelId: config.model };
    }
    return null;
  }, [draftModel?.model, draftModel?.provider, snapshot?.config]);

  // 原因：流式 delta 每次都会生成新的 rows.window 数组引用，但项目规则/记忆召回/模型提示词仅依赖 turnHeader 行。
  // 按 turnHeader 元素引用稳定数组，避免运行期每秒数十次无意义重建 readout model 与悬停预览重渲染。
  const stableTurnHeadersRef = useRef<readonly ConversationRow[]>([]);
  const nextTurnHeaders = (snapshot?.rows.window ?? []).filter((row) => row.kind === "turnHeader");
  const prevTurnHeaders = stableTurnHeadersRef.current;
  if (
    nextTurnHeaders.length !== prevTurnHeaders.length ||
    nextTurnHeaders.some((row, index) => row !== prevTurnHeaders[index])
  ) {
    stableTurnHeadersRef.current = nextTurnHeaders;
  }
  const stableTurnHeaders = stableTurnHeadersRef.current;

  const model = useMemo(
    () =>
      buildConversationContextReadoutModel({
        rows: stableTurnHeaders,
        mutedMemoryFilenames: snapshot?.config.mutedMemoryFilenames,
        promptLibrary,
        promptProjectKey,
        currentModelSelection,
        workspacePath,
      }),
    [
      currentModelSelection,
      promptLibrary,
      promptProjectKey,
      snapshot?.config.mutedMemoryFilenames,
      stableTurnHeaders,
      workspacePath,
    ],
  );

  const canNavigateSettings = Boolean(tabStoreApi) && !readOnly && !selectionSideChat;

  const handleOpenModelPromptSettings = useCallback(
    (promptId?: string) => {
      if (!canNavigateSettings || !promptProjectKey) return;
      openPromptSettings(promptProjectKey, promptId, workspacePath);
    },
    [canNavigateSettings, openPromptSettings, promptProjectKey, workspacePath],
  );

  const handleOpenProjectRulesSettings = useCallback(() => {
    if (!canNavigateSettings || !promptProjectKey) return;
    openPromptSettings(promptProjectKey, PROMPT_RULES_TARGET, workspacePath);
  }, [canNavigateSettings, openPromptSettings, promptProjectKey, workspacePath]);

  const handleOpenMemorySettings = useCallback(() => {
    if (!tabStoreApi || readOnly || selectionSideChat) return;
    setPendingSettingsSection("memory");
    tabStoreApi.getState().openSettingsTab();
  }, [readOnly, selectionSideChat, tabStoreApi]);

  const handleToggleMuteMemory = useCallback(
    async (filename: string, nextMuted: boolean) => {
      if (!sessionId || readOnly || selectionSideChat) return;
      setPendingMuteFilenames((prev) => {
        if (prev.has(filename)) return prev;
        const next = new Set(prev);
        next.add(filename);
        return next;
      });
      try {
        const ack = await dispatchCommand(
          "setMutedMemoryRecall",
          { filename, muted: nextMuted },
          sessionId,
        );
        if (ack.status !== "accepted" && ack.status !== "noop" && ack.status !== "duplicate") {
          toast(
            ack.message || intl.formatMessage({ id: "chat.statusPanel.context.memoryMuteFailed" }),
          );
        }
      } catch (error) {
        toast(
          error instanceof Error
            ? error.message
            : intl.formatMessage({ id: "chat.statusPanel.context.memoryMuteFailed" }),
        );
      } finally {
        setPendingMuteFilenames((prev) => {
          if (!prev.has(filename)) return prev;
          const next = new Set(prev);
          next.delete(filename);
          return next.size > 0 ? next : EMPTY_PENDING_SET;
        });
      }
    },
    [dispatchCommand, intl, readOnly, selectionSideChat, sessionId],
  );

  const visible = !isOfficeMode && !selectionSideChat && (!readOnly || model.hasAnySignal);

  return useMemo(
    () => ({
      visible,
      readOnly,
      model,
      pendingMuteFilenames,
      ...(canNavigateSettings && promptProjectKey
        ? {
            onOpenModelPromptSettings: handleOpenModelPromptSettings,
            onOpenProjectRulesSettings: handleOpenProjectRulesSettings,
          }
        : {}),
      ...(canNavigateSettings ? { onOpenMemorySettings: handleOpenMemorySettings } : {}),
      ...(sessionId && !readOnly && !selectionSideChat
        ? { onToggleMuteMemory: handleToggleMuteMemory }
        : {}),
      loadRulePreview,
      loadMemoryPreview,
    }),
    [
      canNavigateSettings,
      handleOpenMemorySettings,
      handleOpenModelPromptSettings,
      handleOpenProjectRulesSettings,
      handleToggleMuteMemory,
      loadMemoryPreview,
      loadRulePreview,
      model,
      pendingMuteFilenames,
      promptProjectKey,
      readOnly,
      selectionSideChat,
      sessionId,
      visible,
    ],
  );
}

export function useConversationStatusPanelState(params: {
  sessionId: string | null;
  snapshot: ConversationSnapshot | null | undefined;
  draftModel?: { provider?: string; model?: string } | null;
  promptLibrary: PromptLibrary | null | undefined;
  promptProjectKey: string;
  workspacePath: string;
  executionWorkspacePath: string;
  executionWorkspaceIdentity?: string;
  isRemoteWorkspace?: boolean;
  readOnly: boolean;
  selectionSideChat: boolean;
  dispatchCommand: (
    type: CommandType,
    payload: Record<string, unknown>,
    targetSessionId: string | null,
  ) => Promise<CommandAck>;
  effectiveGitSummary: GitRepositorySummary | null | undefined;
  gitDirtyFileCount?: number;
  gitWorktreeChangeSummary: { added: number; removed: number } | null | undefined;
  sessionPlans: readonly ToolCallRow[];
  roleAgents: readonly AgentSummary[];
  autoRoleDelegation: boolean;
  runningSubagents: readonly LCodeSessionRunningSubagent[];
  workflowDisplay: WorkflowTimelineDisplay;
}): {
  isOfficeMode: boolean;
  contextReadout: ConversationContextReadoutController;
  orchestrationProgress: TurnOrchestrationProgress | null;
  statusPanelModel: ConversationStatusPanelModel;
} {
  const isOfficeMode = useIsOfficeMode();
  const orchestrationProgress = useMemo(
    () =>
      isOfficeMode || params.selectionSideChat
        ? null
        : selectSessionOrchestrationProgress({
            rows: params.snapshot?.rows.window,
            workflowRuns: params.snapshot?.workflowRuns?.runs,
          }),
    [
      isOfficeMode,
      params.selectionSideChat,
      params.snapshot?.rows.window,
      params.snapshot?.workflowRuns?.runs,
    ],
  );
  const contextReadout = useConversationContextReadout({
    sessionId: params.sessionId,
    snapshot: params.snapshot,
    draftModel: params.draftModel,
    promptLibrary: params.promptLibrary,
    promptProjectKey: params.promptProjectKey,
    workspacePath: params.executionWorkspacePath,
    workspaceIdentity: params.executionWorkspaceIdentity,
    isRemoteWorkspace: params.isRemoteWorkspace,
    readOnly: params.readOnly,
    selectionSideChat: params.selectionSideChat,
    dispatchCommand: params.dispatchCommand,
  });
  const statusPanelModel = useMemo(
    () =>
      buildConversationStatusPanelModel({
        isOfficeMode,
        workspacePath: params.workspacePath,
        gitSummary: params.effectiveGitSummary,
        gitDirtyFileCount: params.gitDirtyFileCount,
        gitWorktreeChangeSummary: params.gitWorktreeChangeSummary,
        goal: params.selectionSideChat ? null : (params.snapshot?.goal ?? null),
        sessionPlans: params.sessionPlans,
        roleAgents: params.roleAgents,
        autoRoleDelegation: params.autoRoleDelegation,
        showRolesSection: !params.readOnly && !params.selectionSideChat,
        hasContextReadout: contextReadout.visible,
        hasOrchestrationProgress: Boolean(orchestrationProgress),
        backgroundWorks: params.snapshot?.backgroundWorks ?? [],
        runningSubagents: params.runningSubagents,
        workflowRuns: params.snapshot?.workflowRuns?.runs ?? [],
        workflowDisplay: params.workflowDisplay,
      }),
    [
      contextReadout.visible,
      isOfficeMode,
      orchestrationProgress,
      params.autoRoleDelegation,
      params.effectiveGitSummary,
      params.gitDirtyFileCount,
      params.gitWorktreeChangeSummary,
      params.readOnly,
      params.roleAgents,
      params.runningSubagents,
      params.selectionSideChat,
      params.sessionPlans,
      params.snapshot?.backgroundWorks,
      params.snapshot?.goal,
      params.snapshot?.workflowRuns,
      params.workflowDisplay,
      params.workspacePath,
    ],
  );
  return { isOfficeMode, contextReadout, orchestrationProgress, statusPanelModel };
}
