export const WALLET_REQUEST_NOT_SUPPORTED = "wallet_request_not_supported";

/** 回传未获确认或派发后无法跟踪原回合，均不能推定请求未送达。 */
export function isUncertainDeliveryCode(code: unknown): boolean {
  return (
    code === "tool_ack_unconfirmed_transport" ||
    code === "tool_ack_unconfirmed_read" ||
    code === "tool_ack_unconfirmed_invalid" ||
    code === "thread_observation_lost"
  );
}

/** 只消费供应商错误信封，不从正文中搜索业务码。 */
export function readTerminalProviderError(
  body: unknown,
): { providerCode: string; providerMessage?: string; statusCode?: number } | undefined {
  const root = asRecord(body);
  if (!root) return undefined;
  const envelope = root.type === "response.failed" ? asRecord(root.response) : root;
  if (!envelope) return undefined;
  const nestedError = asRecord(envelope.error);
  const error = nestedError ?? envelope;
  const explicitCode = error.providerCode ?? error.error_code ?? error.code;
  // SDK 可能在随后的 error 帧前结束流。仅接受 response.failed 内明确的错误对象，
  // 保留 HTTP 200 传输事实，不把已经派发的请求标为发包前拒绝。
  if (
    root.type === "response.failed" &&
    nestedError &&
    typeof explicitCode === "string" &&
    isUncertainDeliveryCode(explicitCode)
  )
    return {
      providerCode: explicitCode,
      providerMessage: typeof error.message === "string" ? error.message : undefined,
    };
  // 现场网关把固定错误标识放在 message 而非 code；必须同时验证错误 type，
  // 否则普通模型正文提及该标识也可能被误判成失败并改变重试语义。
  const matches =
    explicitCode === WALLET_REQUEST_NOT_SUPPORTED ||
    (explicitCode === undefined &&
      (error.type === WALLET_REQUEST_NOT_SUPPORTED ||
        (error.type === "invalid_request_error" &&
          error.message === WALLET_REQUEST_NOT_SUPPORTED)));
  if (!matches) return undefined;
  return {
    providerCode: WALLET_REQUEST_NOT_SUPPORTED,
    statusCode: 400,
    providerMessage:
      typeof error.message === "string" ? error.message : WALLET_REQUEST_NOT_SUPPORTED,
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
