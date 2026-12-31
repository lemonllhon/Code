import { useMemo } from "react";
import { completeNewModelSelection } from "@lcode/provider";
import { LCODE_AGENT_PROVIDER, type ModelSelection } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  ModelConfigSelect,
  type ModelSelectGroupItem,
} from "@/features/composer/ModelConfigSelect.js";
import { parseModelPickerValue } from "@/features/conversation/model/lcodeSessionProjection.js";
import { useModelSelectionView } from "@/features/settings/providers/hooks/useModelSelectionView.js";
import { encodeCustomModelValue } from "@/features/settings/providers/model/lcodeCustomModelValue.js";
import {
  buildRegistryModelSelectGroups,
  resolveModelDisplayName,
} from "@/features/settings/providers/model/modelSelectionGroups.js";
import type { SettingsSectionId } from "@/features/settings/shell/model/settingsNavigation.js";
import { SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

const INHERIT_ASSISTANT_MODEL = "desktop-assistant:inherit";
const MODEL_NEVER_LOCKED = () => false;

/** 独立桌面助手专属模型选择行：复用 LCode 全局供应商与模型注册表。 */
export function DesktopAssistantModelRow({
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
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
  const modelRead = useModelSelectionView(
    workspacePath ?? "",
    remoteSessionId ?? undefined,
    workspaceIdentity,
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
  const inheritLabel = intl.formatMessage({ id: "settings.desktopAssistant.model.inherit" });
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

  return (
    <SettingsRow
      label={intl.formatMessage({ id: "settings.desktopAssistant.model.title" })}
      description={intl.formatMessage({ id: "settings.desktopAssistant.model.description" })}
      controlLayout="wide"
      control={
        <div
          className="flex flex-wrap items-center gap-2"
          data-testid="desktop-assistant-model-selector"
        >
          <div className="min-w-[220px] max-w-[320px] flex-1">
            <ModelConfigSelect
              modelGroups={modelGroups}
              leadingItems={leadingItems}
              normalizedValue={normalizedValue}
              triggerLabel={triggerLabel}
              showManageModelsAction={false}
              lockReasonMessage=""
              isItemLocked={MODEL_NEVER_LOCKED}
              disabled={disabled}
              onValueChange={handleValueChange}
            />
          </div>
          {onSelectSection ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onSelectSection("modelProvider")}
            >
              {intl.formatMessage({ id: "settings.desktopAssistant.model.manageProviders" })}
            </Button>
          ) : null}
        </div>
      }
    />
  );
}
