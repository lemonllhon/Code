import { useCallback, useEffect, useRef, useState } from "react";
import type { ProviderApiQuotaSnapshot } from "@lcode/shared";
import { useOptionalServices } from "@/shared/hooks/useServices.js";
import { publishApiQuotaSnapshot } from "./providerQuotaCache.js";

/** 按服务实例与供应商身份隔离 API 余额读取，切换供应商后丢弃迟到响应。 */
export function useProviderApiQuotas(providerId: string, enabled: boolean, revisionKey = "") {
  const services = useOptionalServices();
  const service = services?.providerSettingsService;
  // 原因：RPC Proxy 每次属性读取可能返回新函数引用；此前把 `reader` 放进 useEffect 依赖导致
  // 无限 RPC 与重渲染风暴并触发 React #185。改为仅依赖 service 实例与布尔能力标记，在 effect 内现取方法。
  const hasReader = typeof service?.getApiKeyQuotas === "function";
  const [refreshId, setRefreshId] = useState(0);
  const previousRead = useRef({ service, providerId, refreshId });
  const [state, setState] = useState<{
    service: typeof service;
    providerId: string;
    revisionKey: string;
    snapshot: ProviderApiQuotaSnapshot | null;
    loading: boolean;
    error: boolean;
  }>({ service, providerId, revisionKey, snapshot: null, loading: false, error: false });

  useEffect(() => {
    const reader = service?.getApiKeyQuotas;
    if (!enabled || !service || typeof reader !== "function") return;
    let current = true;
    const previous = previousRead.current;
    const force =
      previous.service === service &&
      previous.providerId === providerId &&
      previous.refreshId !== refreshId;
    previousRead.current = { service, providerId, refreshId };
    setState((prev) => {
      const nextSnapshot =
        prev.service === service && prev.providerId === providerId ? prev.snapshot : null;
      if (
        prev.service === service &&
        prev.providerId === providerId &&
        prev.revisionKey === revisionKey &&
        prev.snapshot === nextSnapshot &&
        prev.loading &&
        !prev.error
      ) {
        return prev;
      }
      return {
        service,
        providerId,
        revisionKey,
        snapshot: nextSnapshot,
        loading: true,
        error: false,
      };
    });
    void reader.call(service, providerId, { force }).then(
      (snapshot) => {
        if (!current) return;
        // 仅在请求仍为当前代次时回写全局缓存，避免已取消/迟到响应触发无意义全侧栏同步广播。
        publishApiQuotaSnapshot(service, providerId, snapshot);
        setState({ service, providerId, revisionKey, snapshot, loading: false, error: false });
      },
      () => {
        if (current)
          setState({
            service,
            providerId,
            revisionKey,
            snapshot: null,
            loading: false,
            error: true,
          });
      },
    );
    return () => {
      current = false;
    };
  }, [service, hasReader, providerId, enabled, revisionKey, refreshId]);

  const refresh = useCallback(() => setRefreshId((value) => value + 1), []);
  if (!enabled || !hasReader) {
    return { available: false, snapshot: null, loading: false, error: false, refresh };
  }
  const matched =
    state.service === service &&
    state.providerId === providerId &&
    state.revisionKey === revisionKey;
  return {
    available: true,
    ...(matched ? state : { snapshot: null, loading: true, error: false }),
    refresh,
  };
}
