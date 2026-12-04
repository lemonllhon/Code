import { useCallback, useEffect, useRef, useState } from "react";
import type { ProviderApiQuotaSnapshot } from "@lcode/shared";
import { useOptionalServices } from "@/hooks/useServices.js";
import { publishApiQuotaSnapshot } from "./providerQuotaCache.js";

/** 按服务实例与供应商身份隔离 API 余额读取，切换供应商后丢弃迟到响应。 */
export function useProviderApiQuotas(providerId: string, enabled: boolean, revisionKey = "") {
  const services = useOptionalServices();
  const service = services?.providerSettingsService;
  const reader = service?.getApiKeyQuotas;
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
    if (!enabled || !service || !reader) return;
    let current = true;
    const previous = previousRead.current;
    const force =
      previous.service === service &&
      previous.providerId === providerId &&
      previous.refreshId !== refreshId;
    previousRead.current = { service, providerId, refreshId };
    setState((prev) => ({
      service,
      providerId,
      revisionKey,
      snapshot: prev.service === service && prev.providerId === providerId ? prev.snapshot : null,
      loading: true,
      error: false,
    }));
    void reader.call(service, providerId, { force }).then(
      (snapshot) => {
        publishApiQuotaSnapshot(service, providerId, snapshot);
        if (current)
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
  }, [service, reader, providerId, enabled, revisionKey, refreshId]);

  const refresh = useCallback(() => setRefreshId((value) => value + 1), []);
  if (!enabled || !reader) {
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
