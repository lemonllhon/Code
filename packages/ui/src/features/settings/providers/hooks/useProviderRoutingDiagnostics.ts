import { useCallback, useEffect, useState } from "react";
import type { ProviderRoutingStatusSummary } from "@lcode/shared";
import { useOptionalServices } from "@/shared/hooks/useServices.js";

/** 只读读取 OAuth 连接调度诊断摘要；切换渠道或服务实例时忽略迟到响应。 */
export function useProviderRoutingDiagnostics(channelId: string | null) {
  const services = useOptionalServices();
  const service = services?.providerAccountService;
  // 原因：同 useProviderApiQuotas，禁止把 RPC Proxy 方法引用直接放进 useEffect 依赖数组。
  const hasReader = typeof service?.getRoutingDiagnostics === "function";
  const [refreshId, setRefreshId] = useState(0);
  const [state, setState] = useState<{
    service: typeof service;
    channelId: string | null;
    summary: ProviderRoutingStatusSummary | null;
    loading: boolean;
    error: boolean;
  }>({ service, channelId, summary: null, loading: false, error: false });

  useEffect(() => {
    const reader = service?.getRoutingDiagnostics;
    if (!channelId || !service || typeof reader !== "function") return;
    let current = true;
    setState((prev) => {
      const nextSummary =
        prev.service === service && prev.channelId === channelId ? prev.summary : null;
      if (
        prev.service === service &&
        prev.channelId === channelId &&
        prev.summary === nextSummary &&
        prev.loading &&
        !prev.error
      ) {
        return prev;
      }
      return {
        service,
        channelId,
        summary: nextSummary,
        loading: true,
        error: false,
      };
    });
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
  }, [service, hasReader, channelId, refreshId]);

  const refresh = useCallback(() => setRefreshId((value) => value + 1), []);
  if (!channelId || !hasReader) {
    return { available: false, summary: null, loading: false, error: false, refresh };
  }
  const matched = state.service === service && state.channelId === channelId;
  return {
    available: true,
    ...(matched ? state : { summary: null, loading: true, error: false }),
    refresh,
  };
}
