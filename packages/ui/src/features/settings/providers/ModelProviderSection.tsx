import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type ProviderSettingsFormProvider } from "@/features/settings/providers/model/providerSettingsFormTypes.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
import { useConfirmDialog } from "@/shared/hooks/useConfirmDialog.js";
import { useModelProviders } from "@/features/settings/providers/hooks/useModelProviders.js";
import { usePlatform } from "@/shared/hooks/usePlatform.js";
import { ModelProviderSectionDetail } from "@/features/settings/providers/section/Detail.js";
import { ModelProviderSectionLayout } from "@/features/settings/providers/section/SectionLayout.js";
import { ProviderTemplatePicker } from "@/features/settings/providers/section/ProviderTemplatePicker.js";
import { ProviderAccountsDialog } from "@/features/settings/providers/section/ProviderAccountsDialog.js";
import { InlineEditableProviderCard } from "@/features/settings/providers/section/InlineEditableProviderCard.js";
import { useProviderAccountsDialog } from "@/features/settings/providers/hooks/useProviderAccountsDialog.js";
import { confirmAndDeleteModelProvider } from "@/features/settings/providers/section/modelProviderActions.js";
import { sortModelProvidersForDisplay } from "@/features/settings/providers/model/modelProviderOrdering.js";
import {
  addPendingSettingsSectionListener,
  type SettingsModelProviderTarget,
} from "@/features/settings/shell/model/settingsNavigation.js";
import type {
  ModelProviderNavGroup,
  ModelProviderNavItem,
} from "@/features/settings/providers/section/constants.js";
import { createCustomProviderNodeKey } from "@/features/settings/providers/section/utils.js";
export function ModelProviderSection({
  workspacePath = "",
  connectivityWorkspacePath,
  connectivityWorkspaceRequired = false,
  pendingModelProviderTarget,
  onConsumePendingModelProviderTarget,
}: {
  workspacePath?: string;
  connectivityWorkspacePath?: string;
  connectivityWorkspaceRequired?: boolean;
  pendingModelProviderTarget?: SettingsModelProviderTarget;
  onConsumePendingModelProviderTarget?: () => void;
} = {}) {
  const { intl, locale } = useLCodeIntl();
  const confirmDialog = useConfirmDialog();
  const platform = usePlatform();
  const {
    modelProviders,
    providerTemplates,
    displayOrder,
    loading,
    loadError,
    reload,
    refreshing: modelProvidersRefreshing,
    refresh,
    saveProvider,
    createPersonalProvider,
    addPersonalModel,
    savePersonalModelDraft,
    setPersonalModelEnabled,
    deletePersonalModel,
    deleteProvider,
    reorderProviderModels,
    saveDisplayOrder,
    reorderableProviderIds,
    testModelConnectivity,
    listRemoteModels,
    probeApiKeys,
    providerSettingsView,
  } = useModelProviders({
    workspacePath,
    connectivityWorkspacePath,
    connectivityWorkspaceRequired,
    connectivityUnavailableMessage: intl.formatMessage({
      id: "settings.modelProvider.testModel.localWorkspaceUnavailable",
    }),
  });

  const [selectedNodeKey, setSelectedNodeKey] = useState<string | null>(null);
  const [pendingCreatedProviderId, setPendingCreatedProviderId] = useState<string | null>(null);
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  const [creatingProvider, setCreatingProvider] = useState(false);
  const [invalidProviderTarget, setInvalidProviderTarget] = useState(false);
  // 跨双 forceMount 卡片锁存正在删除的供应商 ID，直至卸载完成再清理，防止 cleanup 补保存导致复活。
  const deletingProviderIdRef = useRef<string | null>(null);
  const {
    selection: oauthDialogSelection,
    openChannel: openOAuthAccounts,
    close: closeOAuthAccounts,
  } = useProviderAccountsDialog();
  const navigationItems = useMemo<ModelProviderNavItem[]>(
    () =>
      sortModelProvidersForDisplay(
        modelProviders.filter((p) => p.config.access?.type !== "zhipu-account"),
        displayOrder,
      ).map((provider) => ({
        key: createCustomProviderNodeKey(provider.providerId),
        type: "custom",
        label: provider.providerName ?? provider.providerId,
        provider,
        statusActive: provider.enabled,
      })),
    [modelProviders, displayOrder],
  );
  const navigationGroups = useMemo<ModelProviderNavGroup[]>(
    () => [
      {
        id: "custom",
        title: intl.formatMessage({ id: "settings.modelProvider.customTitle" }),
        items: navigationItems,
      },
    ],
    [intl, navigationItems],
  );
  const selectedNavItem =
    navigationItems.find((item) => item.key === selectedNodeKey) ?? navigationItems[0] ?? null;
  useEffect(() => {
    if (
      !pendingCreatedProviderId ||
      !modelProviders.some((p) => p.providerId === pendingCreatedProviderId)
    )
      return;
    setSelectedNodeKey(createCustomProviderNodeKey(pendingCreatedProviderId));
    setPendingCreatedProviderId(null);
  }, [modelProviders, pendingCreatedProviderId]);
  const applyTarget = useCallback(
    (target: SettingsModelProviderTarget | undefined) => {
      if (!target) return;
      setSelectedNodeKey(createCustomProviderNodeKey(target.providerId));
      setInvalidProviderTarget(
        !modelProviders.some(
          (p) => p.providerId === target.providerId && p.config.access?.type !== "zhipu-account",
        ),
      );
      setTemplatePickerOpen(false);
    },
    [modelProviders],
  );
  useEffect(() => {
    if (pendingModelProviderTarget) {
      applyTarget(pendingModelProviderTarget);
      onConsumePendingModelProviderTarget?.();
    }
  }, [applyTarget, pendingModelProviderTarget, onConsumePendingModelProviderTarget]);
  useEffect(
    () =>
      addPendingSettingsSectionListener((section, detail) => {
        if (section === "modelProvider" && detail?.modelProviderId)
          applyTarget({ providerId: detail.modelProviderId });
      }),
    [applyTarget],
  );
  useEffect(() => {
    const deletingId = deletingProviderIdRef.current;
    if (deletingId && !modelProviders.some((item) => item.providerId === deletingId)) {
      deletingProviderIdRef.current = null;
    }
  }, [modelProviders]);
  const handleSave = async (provider: ProviderSettingsFormProvider) => {
    await saveProvider(provider);
  };
  const handleDelete = async (
    provider: ProviderSettingsFormProvider,
    options?: { onError?: (error: unknown) => void },
  ) => {
    const deleted = await confirmAndDeleteModelProvider({
      provider,
      confirmDialog,
      intl,
      deleteProvider,
      onBeforeDelete: () => {
        deletingProviderIdRef.current = provider.providerId;
      },
      onError: options?.onError,
    });
    if (!deleted) {
      if (deletingProviderIdRef.current === provider.providerId) {
        deletingProviderIdRef.current = null;
      }
      return false;
    }
    if (selectedNodeKey === createCustomProviderNodeKey(provider.providerId)) {
      setSelectedNodeKey(null);
    }
    return true;
  };
  const isDeletingProvider = useCallback(
    (providerId: string) => deletingProviderIdRef.current === providerId,
    [],
  );
  const handleOpenApiKeyUrl = (url: string) => {
    if (url.trim()) platform.openExternal(url.trim());
  };
  const handleCreateProvider = useCallback(
    async (input: { templateId?: string; providerName?: string }) => {
      setCreatingProvider(true);
      try {
        const created = await createPersonalProvider({ ...input, locale });
        setPendingCreatedProviderId(created.providerId);
        setSelectedNodeKey(createCustomProviderNodeKey(created.providerId));
        setTemplatePickerOpen(false);
      } catch (error) {
        setPendingCreatedProviderId(null);
        throw error;
      } finally {
        setCreatingProvider(false);
      }
    },
    [createPersonalProvider, locale],
  );

  const handleReorderProviderIds = useCallback(
    async (orderedGroupProviderIds: string[]) => {
      const groupProviderIdSet = new Set(orderedGroupProviderIds);
      const currentProviderIds = sortModelProvidersForDisplay(modelProviders, displayOrder).map(
        (provider) => provider.providerId,
      );
      const insertionIndex = currentProviderIds.findIndex((providerId) =>
        groupProviderIdSet.has(providerId),
      );
      if (insertionIndex < 0) {
        return;
      }
      const nextProviderIds = currentProviderIds.filter(
        (providerId) => !groupProviderIdSet.has(providerId),
      );
      nextProviderIds.splice(insertionIndex, 0, ...orderedGroupProviderIds);
      await saveDisplayOrder({
        providerIds: nextProviderIds,
      });
    },
    [displayOrder, modelProviders, saveDisplayOrder],
  );

  if (loadError)
    return (
      <SettingsNotice
        tone="destructive"
        role="alert"
        action={
          <Button size="sm" variant="outline" onClick={reload}>
            {intl.formatMessage({ id: "common.retry" })}
          </Button>
        }
      >
        {loadError.message}
      </SettingsNotice>
    );
  return (
    <ModelProviderSectionLayout
      description={intl.formatMessage({ id: "settings.modelProviderDescription" })}
      refreshLabel={intl.formatMessage({ id: "settings.modelProvider.refresh" })}
      loadingLabel={intl.formatMessage({ id: "common.loading" })}
      presetLoading={loading || modelProvidersRefreshing}
      customLoading={loading || modelProvidersRefreshing}
      onRefresh={() => {
        void refresh();
      }}
      addProviderLabel={intl.formatMessage({ id: "settings.modelProvider.addProviderAction" })}
      onAddProvider={() => setTemplatePickerOpen(true)}
      navigationGroups={navigationGroups}
      selectedNodeKey={selectedNavItem?.key ?? null}
      onSelectNavItem={(item) => {
        setSelectedNodeKey(item.key);
        setTemplatePickerOpen(false);
        setInvalidProviderTarget(false);
      }}
      onReorderProviderIds={handleReorderProviderIds}
      reorderableProviderIds={reorderableProviderIds}
    >
      {invalidProviderTarget && !templatePickerOpen ? (
        <SettingsNotice tone="destructive" surface="inset" role="alert" className="mb-3">
          {intl.formatMessage({ id: "settings.modelProvider.navigationUnavailable" })}
        </SettingsNotice>
      ) : null}
      {templatePickerOpen ? (
        <ProviderTemplatePicker
          onManageOAuthAccounts={openOAuthAccounts}
          templates={providerTemplates}
          creating={creatingProvider}
          onBack={() => setTemplatePickerOpen(false)}
          onCreateFromTemplate={(templateId) => handleCreateProvider({ templateId })}
          onCreateCustom={(providerName) => handleCreateProvider({ providerName })}
        />
      ) : (
        <ModelProviderSectionDetail
          providerSettingsView={providerSettingsView}
          selectedNavItem={selectedNavItem}
          presetLoading={loading || modelProvidersRefreshing}
          onAddProvider={() => setTemplatePickerOpen(true)}
          onSave={handleSave}
          onAddPersonalModel={addPersonalModel}
          onSavePersonalModelDraft={savePersonalModelDraft}
          onSetPersonalModelEnabled={setPersonalModelEnabled}
          onDeletePersonalModel={deletePersonalModel}
          onDelete={handleDelete}
          isDeletingProvider={isDeletingProvider}
          onReorderProviderModels={reorderProviderModels}
          onTestModel={testModelConnectivity}
          onListRemoteModels={listRemoteModels}
          onProbeApiKeys={probeApiKeys}
          onOpenApiKeyUrl={handleOpenApiKeyUrl}
        />
      )}
      {oauthDialogSelection ? (
        <ProviderAccountsDialog
          key={oauthDialogSelection.channelId}
          {...oauthDialogSelection}
          onClose={closeOAuthAccounts}
          modelEditor={(listOAuthModels) => {
            const provider = modelProviders.find(
              (item) =>
                item.config.access?.type === "oauth-account" &&
                item.config.access.channelId === oauthDialogSelection.channelId,
            );
            return provider ? (
              <InlineEditableProviderCard
                provider={provider}
                onSave={handleSave}
                onAddPersonalModel={addPersonalModel}
                onSavePersonalModelDraft={savePersonalModelDraft}
                onSetPersonalModelEnabled={setPersonalModelEnabled}
                onDeletePersonalModel={deletePersonalModel}
                onTestModel={testModelConnectivity}
                onListRemoteModels={async () => ({ models: await listOAuthModels() })}
                onReorderModelIds={(ids) => reorderProviderModels(provider.providerId, ids)}
                settingsRevision={providerSettingsView?.revision}
                hideConnectionSettings
                readOnlyEndpoints
                headerVisible={false}
              />
            ) : null;
          }}
        />
      ) : null}
    </ModelProviderSectionLayout>
  );
}
