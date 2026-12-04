import { useCallback, useEffect, useState } from "react";
import type { ProviderRoutingStatusSummary } from "@lcode/shared";
import { useOptionalServices } from "@/hooks/useServices.js";

/** 只读读取 OAuth 连接调度诊断摘要；切换渠道或服务实例时忽略迟到响应。 */
export function useProviderRoutingDiagnostics(channelId: string | null) {
  const services = useOptionalServices();
  const service = services?.providerAccountService;
  const reader = service?.getRoutingDiagnostics;
  const [refreshId, setRefreshId] = useState(0);
  const [state, setState] = useState<{
    service: typeof service;
    channelId: string | null;
    summary: ProviderRoutingStatusSummary | null;
    loading: boolean;
    error: boolean;
  }>({ service, channelId, summary: null, loading: false, error: false });

  useEffect(() => {
    if (!channelId || !service || !reader) return;
    let current = true;
    setState((prev) => ({
      service,
      channelId,
      summary: prev.service === service && prev.channelId === channelId ? prev.summary : null,
      loading: true,
      error: false,
    }));
    void reader.call(service, channelId).then(
      (summary) => {
        if (current) setState({ service, channelId, summary, loading: false, error: false });
      },
      () => {
        if (current) setState({ service, channelId, summary: null, loading: false, error: true });
      },
    );
    return () => {
      current = false;
    };
  }, [service, reader, channelId, refreshId]);

  const refresh = useCallback(() => setRefreshId((value) => value + 1), []);
  if (!channelId || !reader) {
    return { available: false, summary: null, loading: false, error: false, refresh };
  }
  const matched = state.service === service && state.channelId === channelId;
  return {
    available: true,
    ...(matched ? state : { summary: null, loading: true, error: false }),
    refresh,
  };
}
