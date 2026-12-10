import type { ConfirmDialogRequest } from "@/shared/store/confirmDialogStore.js";
import type { ProviderSettingsFormProvider } from "@/features/settings/providers/model/providerSettingsFormTypes.js";
import { getProviderFormLabel } from "@/features/settings/providers/model/providerSettingsFormTypes.js";
import type { IntlInstance } from "@/shared/i18n/IntlProvider.js";
import { logger } from "@/shared/lib/logger.js";

/** 内置家族账号供应商不可通过普通供应商删除入口移除；其余 API 与 OAuth 供应商均可删除。 */
export function canDeleteModelProvider(
  provider: Pick<ProviderSettingsFormProvider, "config">,
): boolean {
  return provider.config.group !== "zai-family" && provider.config.group !== "bigmodel-family";
}

/**
 * 锁存卡片的删除守卫，避免删除后 React 卸载 cleanup 补保存草稿导致供应商复活。
 *
 * 根因：原先 `.finally()` 在异步删除刚结束、React 尚未卸载组件前就复位 `deleteRequestedRef`，
 * 导致卸载清理仍触发 `commitPendingDraft("cleanup")`。
 * 修复依据：仅当删除被取消或失败（返回 `false` 或抛错）时复位守卫；删除成功时保持锁存直至卸载。
 */
export function runProviderDeleteWithDraftCleanupGuard({
  deleteRequestedRef,
  onDelete,
}: {
  deleteRequestedRef: { current: boolean };
  onDelete?: () => boolean | void | Promise<boolean | void>;
}): void {
  if (!onDelete) return;
  deleteRequestedRef.current = true;
  try {
    const result = onDelete();
    if (
      typeof result === "object" &&
      result !== null &&
      "then" in result &&
      typeof (result as { then?: unknown }).then === "function"
    ) {
      void Promise.resolve(result).then(
        (deleted) => {
          if (deleted === false) deleteRequestedRef.current = false;
        },
        () => {
          deleteRequestedRef.current = false;
        },
      );
      return;
    }
    if (result === false) deleteRequestedRef.current = false;
  } catch (error) {
    deleteRequestedRef.current = false;
    throw error;
  }
}

export async function confirmAndDeleteModelProvider({
  provider,
  confirmDialog,
  intl,
  deleteProvider,
  onBeforeDelete,
  onError,
}: {
  provider: ProviderSettingsFormProvider;
  confirmDialog: (payload: ConfirmDialogRequest) => Promise<boolean>;
  intl: IntlInstance;
  deleteProvider: (providerId: string) => Promise<void>;
  onBeforeDelete?: () => void;
  onError?: (error: unknown) => void;
}): Promise<boolean> {
  if (!canDeleteModelProvider(provider)) {
    return false;
  }

  const isOAuth = provider.config.access?.type === "oauth-account";
  logger.info("[ModelProviderSection] 请求删除模型供应商", {
    providerId: provider.providerId,
    providerName: getProviderFormLabel(provider),
    oauth: isOAuth,
  });

  const confirmed = await confirmDialog({
    title: intl.formatMessage(
      { id: "settings.modelProvider.deleteConfirmTitle" },
      { name: getProviderFormLabel(provider) },
    ),
    description: intl.formatMessage({
      id: isOAuth
        ? "settings.modelProvider.deleteOAuthConfirmDescription"
        : "settings.modelProvider.deleteConfirmDescription",
    }),
    confirmLabel: intl.formatMessage({
      id: "settings.modelProvider.deleteConfirmAction",
    }),
    cancelLabel: intl.formatMessage({ id: "common.cancel" }),
    confirmVariant: "destructive",
  });
  if (!confirmed) {
    logger.info("[ModelProviderSection] 用户取消删除模型供应商", {
      providerId: provider.providerId,
      providerName: getProviderFormLabel(provider),
    });
    return false;
  }

  onBeforeDelete?.();
  try {
    await deleteProvider(provider.providerId);
    return true;
  } catch (error) {
    logger.error("[ModelProviderSection] 删除模型供应商失败", error);
    onError?.(error);
    return false;
  }
}
