import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isApiKeyAccess, type ProviderConfigObject } from "@lcode/provider";
import type { ProviderApiQuotaSnapshot } from "@lcode/shared";
import { useOptionalServices } from "@/shared/hooks/useServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  findModelQuotaBadge,
  summarizeApiProviderQuota,
  summarizeOAuthChannelQuota,
  type CompactQuotaBadge,
  type OAuthAccountQuotaEntry,
} from "./providerQuotaSummary.js";
import {
  ensureApiProviderQuota,
  ensureOAuthChannelQuotas,
  getQuotaCacheSnapshotKey,
  readCachedApiProviderQuota,
  readCachedOAuthChannelEntries,
  subscribeQuotaCache,
} from "./providerQuotaCache.js";

export interface QuotaTargetProvider {
  readonly providerId: string;
  readonly providerName?: string | null;
  readonly config: ProviderConfigObject;
}

export interface ActiveProviderQuotaState {
  readonly kind: "oauth" | "api" | "none";
  readonly providerId: string;
  readonly providerName: string;
  readonly badge: CompactQuotaBadge | null;
  readonly oauthEntries: readonly OAuthAccountQuotaEntry[];
  readonly apiSnapshot: ProviderApiQuotaSnapshot | null;
  readonly loading: boolean;
  readonly refresh: () => void;
  readonly getModelBadge: (modelId: string) => CompactQuotaBadge | null;
}

/** 订阅当前服务实例的额度缓存变更；纯被动订阅，不发起网络请求。 */
export function useCachedQuotaVersion(): string {
  const services = useOptionalServices();
  const oauthService = services?.providerAccountService;
  const apiService = services?.providerSettingsService;
  return useSyncExternalStore(
    useCallback(
      (listener) => subscribeQuotaCache(oauthService, apiService, listener),
      [oauthService, apiService],
    ),
    () => getQuotaCacheSnapshotKey(oauthService, apiService),
    () => "0:0",
  );
}

/** 被动读取单个供应商的已缓存紧凑微标（零网络请求，适用于下拉列表与左侧导航）。 */
export function useCachedProviderQuotaBadge(
  provider: QuotaTargetProvider | null | undefined,
  modelId?: string,
): CompactQuotaBadge | null {
  const services = useOptionalServices();
  const { locale } = useLCodeIntl();
  useCachedQuotaVersion();
  if (!provider) return null;
  if (provider.config.access?.type === "oauth-account") {
    const entries = readCachedOAuthChannelEntries(
      services?.providerAccountService,
      provider.config.access.channelId,
    );
    return summarizeOAuthChannelQuota(entries, locale, modelId)?.badge ?? null;
  }
  if (isApiKeyAccess(provider.config.access)) {
    const snapshot = readCachedApiProviderQuota(
      services?.providerSettingsService,
      provider.providerId,
    );
    return snapshot ? summarizeApiProviderQuota(snapshot, locale) : null;
  }
  return null;
}

/** 按需读取单个目标供应商的额度（复用 Host 60s 缓存，不做前端轮询）。 */
export function useOnDemandProviderQuota(
  target: QuotaTargetProvider | null | undefined,
  options: {
    enabled: boolean;
    modelId?: string;
    /** 对话完成轮次或外部事件变更时递增，按需轻刷（仍受 60s 缓存节流）。 */
    triggerKey?: string;
  },
): ActiveProviderQuotaState {
  const services = useOptionalServices();
  const { locale } = useLCodeIntl();
  const oauthService = services?.providerAccountService;
  const apiService = services?.providerSettingsService;
  useCachedQuotaVersion();

  const [refreshEpoch, setRefreshEpoch] = useState(0);
  const [loading, setLoading] = useState(false);
  const prevRef = useRef<{
    providerId: string | null;
    oauthService: typeof oauthService;
    apiService: typeof apiService;
    refreshEpoch: number;
  }>({ providerId: null, oauthService, apiService, refreshEpoch: 0 });

  const access = target?.config.access;
  const kind: "oauth" | "api" | "none" = !target
    ? "none"
    : access?.type === "oauth-account"
      ? "oauth"
      : isApiKeyAccess(access)
        ? "api"
        : "none";
  const channelId = access?.type === "oauth-account" ? access.channelId : null;
  const providerId = target?.providerId ?? "";
  const providerName = target?.providerName?.trim() || providerId;

  useEffect(() => {
    if (!options.enabled || !target || kind === "none") return;
    const prev = prevRef.current;
    const force =
      prev.providerId === target.providerId &&
      prev.oauthService === oauthService &&
      prev.apiService === apiService &&
      prev.refreshEpoch !== refreshEpoch;
    prevRef.current = {
      providerId: target.providerId,
      oauthService,
      apiService,
      refreshEpoch,
    };

    let active = true;
    const run = async () => {
      setLoading(true);
      try {
        if (kind === "oauth" && channelId && oauthService) {
          await ensureOAuthChannelQuotas(oauthService, channelId, { force });
        } else if (kind === "api" && apiService) {
          await ensureApiProviderQuota(apiService, target.providerId, { force });
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void run();
    return () => {
      active = false;
    };
  }, [
    options.enabled,
    options.triggerKey,
    target?.providerId,
    kind,
    channelId,
    oauthService,
    apiService,
    refreshEpoch,
  ]);

  const refresh = useCallback(() => setRefreshEpoch((value) => value + 1), []);
  const oauthEntries =
    kind === "oauth" && channelId ? readCachedOAuthChannelEntries(oauthService, channelId) : [];
  const apiSnapshot =
    kind === "api" && providerId ? readCachedApiProviderQuota(apiService, providerId) : null;

  const badge =
    kind === "oauth"
      ? (summarizeOAuthChannelQuota(oauthEntries, locale, options.modelId)?.badge ?? null)
      : kind === "api" && apiSnapshot
        ? summarizeApiProviderQuota(apiSnapshot, locale)
        : null;

  const getModelBadge = useCallback(
    (modelId: string) =>
      kind === "oauth" ? findModelQuotaBadge(oauthEntries, modelId, locale) : null,
    [kind, oauthEntries, locale],
  );

  return {
    kind,
    providerId,
    providerName,
    badge,
    oauthEntries,
    apiSnapshot,
    loading,
    refresh,
    getModelBadge,
  };
}
