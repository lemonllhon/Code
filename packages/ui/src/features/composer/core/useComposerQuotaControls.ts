import { useMemo } from "react";
import type { ModelSelectionView } from "@lcode/services";
import type { ConversationSnapshot, SessionConfigState } from "@lcode/shared/lcode-protocol-v4";
import { createModelSelectQuotaDecorators } from "@/features/settings/providers/badges/ProviderQuotaBadge.js";
import { useOnDemandProviderQuota } from "@/features/settings/providers/hooks/useProviderQuotaPresentation.js";
import { useTokenUsageStatusBarSettings } from "@/features/settings/usage-stats/hooks/useTokenUsageStatusBarSettings.js";
import { hasStatusBarConversation } from "./tokenUsageStatusBarModel.js";

/** 汇聚 Composer 状态栏与模型选择器的额度呈现逻辑，避免 V4ComposerToolbar 膨胀。 */
export function useComposerQuotaControls(
  modelSelectionView: ModelSelectionView | null,
  effectiveConfig: SessionConfigState | null,
  sessionSnapshot: ConversationSnapshot | null | undefined,
  draftMode: boolean,
) {
  const { preferences: statusBarPreferences } = useTokenUsageStatusBarSettings();
  const activeProviderId = effectiveConfig?.provider ?? sessionSnapshot?.config.provider ?? null;
  const activeModelId = effectiveConfig?.model ?? sessionSnapshot?.config.model ?? undefined;
  const activeQuotaTarget = useMemo(
    () =>
      activeProviderId
        ? (modelSelectionView?.providers.find((item) => item.providerId === activeProviderId) ??
          null)
        : null,
    [activeProviderId, modelSelectionView?.providers],
  );
  // 仅在对话轮次进入终态时更新触发键，避免流式输出期间重复触发额度读取。
  const sessionPhase = sessionSnapshot?.control.phase;
  const terminalTurnId =
    sessionPhase === "completedSuccess" ||
    sessionPhase === "completedInterrupted" ||
    sessionPhase === "error"
      ? (sessionSnapshot?.rows.window.at(-1)?.turnId ?? "")
      : "";
  const activeQuotaState = useOnDemandProviderQuota(activeQuotaTarget, {
    enabled:
      statusBarPreferences.enabled &&
      statusBarPreferences.quota &&
      hasStatusBarConversation(sessionSnapshot, draftMode),
    modelId: activeModelId,
    triggerKey: terminalTurnId ? `${sessionPhase}:${terminalTurnId}` : "",
  });
  const modelSelectQuotaDecorators = useMemo(
    () => createModelSelectQuotaDecorators(modelSelectionView),
    [modelSelectionView],
  );
  return { statusBarPreferences, activeQuotaState, modelSelectQuotaDecorators };
}
