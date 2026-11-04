export const WALLET_REQUEST_NOT_SUPPORTED = "wallet_request_not_supported";

/** 只消费供应商错误信封，不从正文中搜索业务码。 */
export function readWalletRequestRejection(
  body: unknown,
): { providerCode: typeof WALLET_REQUEST_NOT_SUPPORTED; providerMessage: string } | undefined {
  const root = asRecord(body);
  if (!root) return undefined;
  const envelope = root.type === "response.failed" ? asRecord(root.response) : root;
  if (!envelope) return undefined;
  const error = asRecord(envelope.error) ?? envelope;
  const explicitCode = error.providerCode ?? error.error_code ?? error.code;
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
    providerMessage:
      typeof error.message === "string" ? error.message : WALLET_REQUEST_NOT_SUPPORTED,
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
