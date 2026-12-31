import { useMemo } from "react";
import { completeNewModelSelection } from "@lcode/provider";
import { LCODE_AGENT_PROVIDER, type ModelSelection } from "@lcode/shared";
import {
  ModelConfigSelect,
  type ModelSelectGroupItem,
} from "@/features/composer/ModelConfigSelect.js";
import { parseModelPickerValue } from "@/features/conversation/model/lcodeSessionProjection.js";
import { useModelSelectionServiceView } from "@/features/settings/providers/hooks/useModelSelectionView.js";
import { encodeCustomModelValue } from "@/features/settings/providers/model/lcodeCustomModelValue.js";
import {
  buildRegistryModelSelectGroups,
  resolveModelDisplayName,
} from "@/features/settings/providers/model/modelSelectionGroups.js";
import {
  setPendingSettingsSectionIntent,
  type SettingsSectionId,
} from "@/features/settings/shell/model/settingsNavigation.js";
import { SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";
import { useOptionalServices } from "@/shared/hooks/useServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

const INHERIT_ASSISTANT_MODEL = "desktop-assistant:inherit";
const MODEL_NEVER_LOCKED = () => false;

/** 独立桌面助手专属模型选择行：直接复用本地 Host 的供应商与模型注册表。 */
export function DesktopAssistantModelRow({
  modelSelection,
  disabled,
  onChange,
  onSelectSection,
}: {
  workspacePath?: string | null;
  workspaceIdentity?: string;
  remoteSessionId?: string | null;
  modelSelection?: ModelSelection | null;
  disabled: boolean;
  onChange: (next: ModelSelection | null) => void;
  onSelectSection?: (section: SettingsSectionId) => void;
}) {
  const { intl } = useLCodeIntl();
  const services = useOptionalServices();
  // 修复原因：原实现调用 useModelSelectionView(workspacePath)，未打开本地工作区或处于远端 SSH 标签时会返回
  // unavailable 导致候选列表为空；独立桌面助手始终运行在本地 Host，直接读取本地 modelSelectionService。
  const modelRead = useModelSelectionServiceView(
    services?.modelSelectionService ?? null,
    Boolean(services?.modelSelectionService),
    "missing-target",
  );
  const modelView = modelRead.state.status === "ready" ? modelRead.state.view : null;
  const modelGroups = useMemo(
    () =>
      modelView === null
        ? []
        : buildRegistryModelSelectGroups(LCODE_AGENT_PROVIDER, modelView, {
            apiKeyLabel: intl.formatMessage({ id: "settings.modelProvider.apiKey" }),
          }),
    [intl, modelView],
  );
  const inheritBaseLabel = intl.formatMessage({ id: "settings.desktopAssistant.model.inherit" });
  const defaultModelName = useMemo(() => {
    const preferred = modelView?.preferredSelection;
    if (!preferred) return null;
    const encoded = encodeCustomModelValue(preferred.providerId, preferred.modelId);
    return resolveModelDisplayName(modelGroups, encoded) ?? preferred.modelId;
  }, [modelGroups, modelView]);
  const inheritLabel = defaultModelName
    ? `${inheritBaseLabel} (${defaultModelName})`
    : inheritBaseLabel;
  const leadingItems = useMemo<ModelSelectGroupItem[]>(
    () => [{ key: INHERIT_ASSISTANT_MODEL, value: INHERIT_ASSISTANT_MODEL, name: inheritLabel }],
    [inheritLabel],
  );
  const current = modelSelection ?? undefined;
  const normalizedValue = current
    ? encodeCustomModelValue(current.providerId, current.modelId)
    : INHERIT_ASSISTANT_MODEL;
  const triggerLabel = useMemo(() => {
    if (!current) return inheritLabel;
    return resolveModelDisplayName(modelGroups, normalizedValue) ?? current.modelId;
  }, [current, inheritLabel, modelGroups, normalizedValue]);

  const handleValueChange = (nextValue: string) => {
    if (nextValue === INHERIT_ASSISTANT_MODEL) {
      onChange(null);
      return;
    }
    const picked = parseModelPickerValue(nextValue);
    if (!picked) return;
    const completed =
      modelView === null ? picked : (completeNewModelSelection(modelView, picked) ?? picked);
    onChange(completed);
  };

  const handleManageProviders = () => {
    if (onSelectSection) {
      onSelectSection("modelProvider");
      return;
    }
    setPendingSettingsSectionIntent("modelProvider");
  };

  return (
    <SettingsRow
      label={intl.formatMessage({ id: "settings.desktopAssistant.model.title" })}
      description={intl.formatMessage({ id: "settings.desktopAssistant.model.description" })}
      controlLayout="wide"
      control={
        <div className="w-full min-w-0" data-testid="desktop-assistant-model-selector">
          {/* 修复原因：ModelConfigSelect 默认 labelVisibilityClassName 为 "hidden @xl/composer:inline-flex"
              且触发器为无边框 ghost 样式，离开聊天输入区容器后文字会被 hidden 隐藏只剩一个下拉箭头。 */}
          <ModelConfigSelect
            modelGroups={modelGroups}
            leadingItems={leadingItems}
            normalizedValue={normalizedValue}
            triggerLabel={triggerLabel}
            showManageModelsAction
            manageModelsLabel={intl.formatMessage({
              id: "settings.desktopAssistant.model.manageProviders",
            })}
            onManageModels={handleManageProviders}
            lockReasonMessage=""
            isItemLocked={MODEL_NEVER_LOCKED}
            disabled={disabled}
            pending={modelRead.state.status === "loading"}
            contentSide="bottom"
            contentAlign="start"
            focusSelectorOnClose={null}
            labelVisibilityClassName="inline-flex min-w-0"
            triggerClassName="h-9 w-full min-w-0 justify-between rounded-lg border border-input-border bg-input px-3 text-foreground hover:bg-surface-hover"
            triggerLabelClassName="inline-flex min-w-0 flex-1 truncate text-left"
            triggerTestId="desktop-assistant-model-trigger"
            onValueChange={handleValueChange}
          />
        </div>
      }
    />
  );
}
