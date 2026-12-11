import { ModelFailureReason, type ErrorAttribution } from "@lcode/contracts";

const modelFailureReasons = new Set<string>(Object.values(ModelFailureReason));

/** 异常 message/detail/stack 可能含整段模型输入，生产日志仅投影已分类的事实。 */
export function executionFailureLogFields({ attribution }: { attribution?: ErrorAttribution }) {
  const reason = attribution?.reason;
  const providerErrorCode = attribution?.providerErrorCode;
  return {
    reason: reason && modelFailureReasons.has(reason) ? reason : ModelFailureReason.Unknown,
    ...(attribution?.errorPhase ? { errorPhase: attribution.errorPhase } : {}),
    ...(attribution?.statusCode ? { statusCode: attribution.statusCode } : {}),
    ...(attribution?.retryable !== undefined ? { retryable: attribution.retryable } : {}),
    ...(providerErrorCode === "upstream_http2_stream_error" ||
    /^\d{1,6}$/u.test(providerErrorCode ?? "")
      ? { providerErrorCode }
      : {}),
  };
}
