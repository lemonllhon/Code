import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ProviderAccountQuota,
  ProviderUsageRequest,
  ProviderUsageSnapshot,
} from "@lcode/shared";
import { useServices } from "@/shared/hooks/useServices.js";
import { useUsageModelAliases } from "./useUsageModelAliases.js";
import {
  publishOAuthQuota,
  readCachedOAuthAccountQuota,
} from "@/features/settings/providers/hooks/providerQuotaCache.js";

/** 筛选和服务实例共同标识读取范围，晚到响应不能把上个账号的数据放回页面。 */
export function useProviderUsageStats(
  request: ProviderUsageRequest,
  options: { enabled?: boolean } = {},
) {
  const { usageStatsService: service } = useServices();
  const modelAliases = useUsageModelAliases();
  const key = JSON.stringify({ ...request, modelAliases });
  const enabled = options.enabled ?? true;
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{
    service: typeof service;
    key: string;
    snapshot: ProviderUsageSnapshot | null;
    loading: boolean;
    error: "workspace" | "unavailable" | null;
  }>({ service, key, snapshot: null, loading: true, error: null });
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    setState((previous) => ({
      service,
      key,
      snapshot: previous.service === service && previous.key === key ? previous.snapshot : null,
      loading: true,
      error: null,
    }));
    void Promise.resolve()
      .then(() => service.getProviderUsageSnapshot(JSON.parse(key) as ProviderUsageRequest))
      .then(
        (snapshot) => {
          if (current) setState({ service, key, snapshot, loading: false, error: null });
        },
        (error: unknown) => {
          if (!current) return;
          const unavailable =
            error instanceof Error && error.message.includes("no_active_workspace");
          setState({
            service,
            key,
            snapshot: null,
            loading: false,
            error: unavailable ? "workspace" : "unavailable",
          });
        },
      );
    return () => {
      current = false;
    };
  }, [service, key, revision, enabled]);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  return {
    ...(!enabled
      ? { snapshot: null, loading: false, error: null }
      : state.service === service && state.key === key
        ? state
        : { snapshot: null, loading: true, error: null }),
    refresh,
  };
}

export function useProviderAccountQuota(
  connectionId: string,
  accountScopeKey: string | number,
  refreshEpoch = 0,
) {
  const { providerAccountService: service } = useServices();
  const [refreshId, setRefreshId] = useState(0);
  const previousRead = useRef({ service, connectionId, refreshId, refreshEpoch });
  const initialCached = readCachedOAuthAccountQuota(service, connectionId);
  const [state, setState] = useState<{
    service: typeof service;
    connectionId: string;
    accountScopeKey: string | number;
    quota: ProviderAccountQuota | null;
    loading: boolean;
    error: boolean;
  }>({
    service,
    connectionId,
    accountScopeKey,
    quota: initialCached,
    loading: initialCached === null,
    error: false,
  });
  useEffect(() => {
    let current = true;
    // 强制刷新是一次操作，账号目录 revision 更新不能重复消费；切换 Host/账号也不能继承旧操作。
    const previous = previousRead.current;
    const force =
      previous.service === service &&
      previous.connectionId === connectionId &&
      (previous.refreshId !== refreshId || previous.refreshEpoch !== refreshEpoch);
    previousRead.current = { service, connectionId, refreshId, refreshEpoch };
    if (!service) {
      setState({
        service,
        connectionId,
        accountScopeKey,
        quota: null,
        loading: false,
        error: true,
      });
      return;
    }
    // 根因：任一账号 getQuota 回写 signIn="kept" 都会递增全局 view.revision，此前将全表卡片置空重拉导致 15~25 并发风暴。
    // 修复依据：非强制刷新优先命中 60s 共享缓存；后台重拉期间保留同账号旧读数避免闪烁。
    const cached = !force ? readCachedOAuthAccountQuota(service, connectionId) : null;
    if (cached) {
      setState({
        service,
        connectionId,
        accountScopeKey,
        quota: cached,
        loading: false,
        error: false,
      });
      return;
    }
    setState((previous) => ({
      service,
      connectionId,
      accountScopeKey,
      quota:
        previous.service === service && previous.connectionId === connectionId
          ? previous.quota
          : null,
      loading: true,
      error: false,
    }));
    void service.getQuota(connectionId, force).then(
      (quota) => {
        if (!current) return;
        // 仅在请求仍为当前代次时发布共享缓存，避免过期响应覆盖或触发冗余侧栏广播。
        publishOAuthQuota(service, connectionId, quota);
        setState({ service, connectionId, accountScopeKey, quota, loading: false, error: false });
      },
      () => {
        if (current)
          setState({
            service,
            connectionId,
            accountScopeKey,
            quota: null,
            loading: false,
            error: true,
          });
      },
    );
    return () => {
      current = false;
    };
  }, [service, connectionId, accountScopeKey, refreshId, refreshEpoch]);
  const refresh = useCallback(() => {
    setRefreshId((value) => value + 1);
  }, []);
  return {
    ...(state.service === service &&
    state.connectionId === connectionId &&
    state.accountScopeKey === accountScopeKey
      ? state
      : {
          quota:
            state.service === service && state.connectionId === connectionId ? state.quota : null,
          loading: true,
          error: false,
        }),
    refresh,
  };
}
