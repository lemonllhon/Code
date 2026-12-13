import type { ProviderRemoteModelCatalog } from "@lcode/services";
import type { ProviderApiKeyProbeRunOptions } from "@/features/settings/providers/hooks/providerApiKeyProbe.js";
import {
  getProviderFormApiKeyManagementUrl,
  getProviderFormLabel,
  type ProviderSettingsFormProvider,
} from "@/features/settings/providers/model/providerSettingsFormTypes.js";
import { Package } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { SettingsEmptyState } from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { ModelProviderNavItem } from "./constants.js";
import { InlineEditableProviderCard } from "./InlineEditableProviderCard.js";
import { canDeleteModelProvider } from "./modelProviderActions.js";
import { ProviderAccountsDetails } from "./ProviderAccountsContent.js";
import { useProviderDetailFeedback } from "./ProviderDetailFeedback.js";
import { ProviderManagement } from "./ProviderManagement.js";
import { ProviderPolicyPanel } from "./ProviderPolicyPanel.js";
import type { TestProviderModelConnectivity } from "@/features/settings/providers/hooks/useModelProviders.js";
import type { ProviderApiKeyProbeResult, ProviderSettingsView } from "@lcode/services";
import type { SavePersonalModelDraftInput } from "@lcode/provider";
export function ModelProviderSectionDetail({
  selectedNavItem,
  presetLoading,
  onAddProvider,
  onSave,
  onAddPersonalModel,
  onSavePersonalModelDraft,
  onSetPersonalModelEnabled,
  onDeletePersonalModel,
  onDelete,
  isDeletingProvider,
  onReorderProviderModels,
  onTestModel,
  onListRemoteModels,
  onProbeApiKeys,
  onOpenApiKeyUrl,
  providerSettingsView,
}: {
  selectedNavItem: ModelProviderNavItem | null;
  presetLoading: boolean;
  onAddProvider?: () => void;
  providerSettingsView?: ProviderSettingsView | null;
  onOpenApiKeyUrl: (url: string) => void;
  onSave: (config: ProviderSettingsFormProvider) => void | Promise<void>;
  onAddPersonalModel?: (
    providerId: string,
    modelId: string,
    config: ProviderSettingsFormProvider["models"][number]["personalConfig"],
    useRecommendedConfig?: boolean,
  ) => Promise<unknown>;
  onSavePersonalModelDraft?: (input: SavePersonalModelDraftInput) => Promise<unknown>;
  onSetPersonalModelEnabled?: (
    providerId: string,
    modelId: string,
    enabled: boolean,
    serviceTiers?: readonly string[],
  ) => Promise<unknown>;
  onDeletePersonalModel?: (providerId: string, modelId: string) => Promise<unknown>;
  onDelete: (
    provider: ProviderSettingsFormProvider,
    options?: { onError?: (error: unknown) => void },
  ) => Promise<boolean | void>;
  isDeletingProvider?: (providerId: string) => boolean;
  onReorderProviderModels?: (providerId: string, modelIds: string[]) => Promise<void>;
  onTestModel: TestProviderModelConnectivity;
  onListRemoteModels?: (providerId: string) => Promise<ProviderRemoteModelCatalog>;
  onProbeApiKeys?: (
    providerId: string,
    keyIds: readonly string[],
    options?: ProviderApiKeyProbeRunOptions,
  ) => Promise<readonly ProviderApiKeyProbeResult[]>;
}) {
  const { intl } = useLCodeIntl();
  const { dismissFeedback, showFeedback } = useProviderDetailFeedback();
  if (!selectedNavItem?.provider)
    return (
      <div className="p-4">
        <SettingsEmptyState
          surface="inset"
          icon={<Package />}
          description={intl.formatMessage({
            id: presetLoading ? "common.loading" : "settings.modelProvider.empty",
          })}
          action={
            !presetLoading && onAddProvider ? (
              <Button size="sm" variant="outline" onClick={onAddProvider}>
                {intl.formatMessage({ id: "settings.modelProvider.addProviderAction" })}
              </Button>
            ) : undefined
          }
        />
      </div>
    );
  const modelEditingProps = {
    onAddPersonalModel,
    onSavePersonalModelDraft,
    onSetPersonalModelEnabled,
    onDeletePersonalModel,
    onListRemoteModels,
    onProbeApiKeys,
    settingsRevision: providerSettingsView?.revision,
  };
  const customProvider = selectedNavItem.provider;
  const canDelete = canDeleteModelProvider(customProvider);
  const handleDeleteWithFeedback = (
    provider: ProviderSettingsFormProvider,
  ): Promise<boolean | void> => {
    const feedbackKey = `provider-delete:${provider.providerId}`;
    dismissFeedback(feedbackKey);
    return onDelete(provider, {
      onError: (error) => {
        // 修复：删除失败原先被静默吞掉；通过详情反馈条提示失败原因并允许直接重试。
        showFeedback({
          key: feedbackKey,
          state: "failure",
          message: intl.formatMessage(
            { id: "settings.modelProvider.providerDeleteFailure" },
            {
              provider: getProviderFormLabel(provider),
              error: error instanceof Error ? error.message : String(error),
            },
          ),
          actionLabel: intl.formatMessage({ id: "common.retry" }),
          onAction: () => {
            void handleDeleteWithFeedback(provider);
          },
          dismissible: true,
          dismissLabel: intl.formatMessage({ id: "common.close" }),
        });
      },
    });
  };
  const policy = <ProviderPolicyPanel provider={customProvider} />;
  const models = (listModels = onListRemoteModels) => (
    <InlineEditableProviderCard
      provider={customProvider}
      onSave={onSave}
      {...modelEditingProps}
      isDeletingProvider={isDeletingProvider}
      onListRemoteModels={listModels}
      onTestModel={onTestModel}
      onReorderModelIds={
        onReorderProviderModels
          ? (ids) => onReorderProviderModels(customProvider.providerId, ids)
          : undefined
      }
      hideConnectionSettings
      headerVisible={false}
    />
  );
  if (customProvider.config.access?.type === "oauth-account") {
    const channelId = customProvider.config.access.channelId;
    return (
      <ProviderAccountsDetails
        key={channelId}
        channelId={channelId}
        title={selectedNavItem.label}
        modelEditor={(listModels) => models(async () => ({ models: await listModels() }))}
        renderSections={(sections) => (
          <ProviderManagement
            provider={customProvider}
            {...sections}
            policy={policy}
            onDelete={canDelete ? () => void handleDeleteWithFeedback(customProvider) : undefined}
          />
        )}
      />
    );
  }
  const customApiKeyUrl = customProvider.templateId
    ? getProviderFormApiKeyManagementUrl(customProvider)
    : undefined;
  return (
    <ProviderManagement
      key={customProvider.providerId}
      provider={customProvider}
      policy={policy}
      models={models()}
      onDelete={canDelete ? () => void handleDeleteWithFeedback(customProvider) : undefined}
      connection={
        <InlineEditableProviderCard
          provider={customProvider}
          onSave={onSave}
          {...modelEditingProps}
          isDeletingProvider={isDeletingProvider}
          hideModels
          onDelete={canDelete ? () => handleDeleteWithFeedback(customProvider) : undefined}
          onTestModel={onTestModel}
          presetApiKeyUrl={customApiKeyUrl}
          readOnlyEndpoints={false}
          nameEditable
          onOpenPresetApiKey={customApiKeyUrl ? () => onOpenApiKeyUrl(customApiKeyUrl) : undefined}
        />
      }
    />
  );
}
