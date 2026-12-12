import { inspectReasoningMap } from "@lcode/shared/model-config";
import type { ReactNode } from "react";
import type { ModelConfigObject, ModelConfigResolution } from "@lcode/provider";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { ProviderModelDraftValues } from "./providerModelMetadata.js";
import { JsonSlotEditor } from "./ProviderModelMetadataFields.js";
import { ProviderModelReasoningLevelEditor } from "./ProviderModelReasoningLevelEditor.js";
import { ModelConfigHelp } from "./ModelConfigHelp.js";

// 同名模型的网关方言不同。只由用户显式填入当前草稿，沿原保存逻辑写入精确模型规则。
const BOOLEAN_THINKING_MAP = `reasoningLevel == "disabled" || reasoningLevel == "off" || reasoningLevel == "none"
  ? {"thinking": false}
  : {"thinking": true, "reasoning_effort": reasoningLevel}`;

export function ModelSettingsGroup({
  group,
  children,
}: {
  group: "basic" | "tokens" | "modalities" | "capabilities" | "reasoning" | "advanced";
  children: ReactNode;
}) {
  return (
    <section className="space-y-4" data-model-settings-group={group}>
      {children}
    </section>
  );
}

export function ProviderModelReasoningSettings({
  draft,
  personalConfig,
  inheritedConfig,
  reasoningSource,
  overrideFields,
  onDraftChange,
  showBooleanThinkingPreset,
}: {
  draft: ProviderModelDraftValues;
  personalConfig?: ModelConfigObject;
  inheritedConfig?: ModelConfigObject;
  reasoningSource?: ModelConfigResolution["reasoningSource"];
  overrideFields?: ReadonlySet<string>;
  onDraftChange: (patch: Partial<ProviderModelDraftValues>) => void;
  showBooleanThinkingPreset?: boolean;
}) {
  const { intl } = useLCodeIntl();

  const customValues =
    draft.useRecommendedConfigValue === false || overrideFields?.has("reasoningLevelValuesValue");
  const customMap = draft.reasoningLevelMapValue.trim();
  const source = customValues ? "personal" : reasoningSource;
  const map =
    draft.useRecommendedConfigValue === false
      ? customMap
      : customMap || inheritedConfig?.optionSpecs?.reasoningLevel?.map;
  const patches = map ? inspectReasoningMap(map, draft.reasoningLevelValuesValue) : undefined;
  const fields = new Set<string>();
  for (const patch of patches?.values() ?? []) {
    for (const [key, value] of Object.entries(patch)) {
      if (value && typeof value === "object") {
        for (const child of Object.keys(value)) fields.add(`${key}.${child}`);
      } else if (value != null) fields.add(key);
    }
  }
  return (
    <ModelSettingsGroup group="reasoning">
      <div className="space-y-1">
        <div className="block text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.modelProvider.reasoningLevelsOrdered" })}
          <ModelConfigHelp field="reasoningLevelsOrdered" />
        </div>
        {source ? (
          <div
            data-reasoning-source={source}
            className="break-words text-ui-caption text-foreground-subtle"
          >
            {intl.formatMessage(
              { id: "settings.modelProvider.reasoningSource" },
              {
                source: intl.formatMessage({
                  id: `settings.modelProvider.reasoningSource.${source}`,
                }),
              },
            )}
            {customMap && !customValues
              ? ` · ${intl.formatMessage({ id: "settings.modelProvider.personalReasoningMap" })}`
              : null}
            {fields.size ? (
              <div className="break-all">
                {intl.formatMessage(
                  { id: "settings.modelProvider.reasoningFields" },
                  { fields: [...fields].join(", ") },
                )}
              </div>
            ) : null}
          </div>
        ) : null}
        <ProviderModelReasoningLevelEditor
          values={draft.reasoningLevelValuesValue}
          overridden={
            overrideFields
              ? overrideFields.has("reasoningLevelValuesValue")
              : personalConfig?.optionSpecs?.reasoningLevel?.values !== undefined
          }
          addLabel={intl.formatMessage({ id: "settings.modelProvider.reasoningLevelAdd" })}
          deleteLabel={intl.formatMessage({
            id: "settings.modelProvider.reasoningLevelDelete",
          })}
          onChange={(reasoningLevelValuesValue) => onDraftChange({ reasoningLevelValuesValue })}
        />
      </div>
      <div className="space-y-2" data-model-reasoning-level-map-editor="true">
        <JsonSlotEditor
          label={intl.formatMessage({ id: "settings.modelProvider.reasoningLevelMapping" })}
          labelHelp={<ModelConfigHelp field="reasoningLevelMapping" />}
          value={draft.reasoningLevelMapValue}
          effectiveValue={
            draft.useRecommendedConfigValue === false
              ? undefined
              : (inheritedConfig?.optionSpecs?.reasoningLevel?.map ?? undefined)
          }
          overridden={
            overrideFields
              ? overrideFields.has("reasoningLevelMapValue")
              : personalConfig?.optionSpecs?.reasoningLevel?.map !== undefined
          }
          onChange={(reasoningLevelMapValue) => onDraftChange({ reasoningLevelMapValue })}
        />
        {showBooleanThinkingPreset ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={draft.reasoningLevelMapValue.trim() === BOOLEAN_THINKING_MAP}
            onClick={() => onDraftChange({ reasoningLevelMapValue: BOOLEAN_THINKING_MAP })}
          >
            {intl.formatMessage({ id: "settings.modelProvider.applyBooleanThinkingMapping" })}
          </Button>
        ) : null}
      </div>
    </ModelSettingsGroup>
  );
}
