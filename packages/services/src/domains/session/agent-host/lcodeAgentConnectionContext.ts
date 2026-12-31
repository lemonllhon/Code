export type LCodeAgentV4ClientMode = "desktop-continuous" | "web-remote-replayable";

export interface LCodeAgentV4ConnectionContext {
  connectionId: string;
  clientMode: LCodeAgentV4ClientMode;
  role?: "terminal-client" | "trusted-host-relay";
  source?: "desktop-assistant";
}

const TRUSTED_CONNECTION_FIELD = "__lcodeTrustedV4Connection";

type TrustedConnectionCarrier = {
  [TRUSTED_CONNECTION_FIELD]?: LCodeAgentV4ConnectionContext;
};

/**
 * 该字段只在 host facade → base/remote service proxy 之间传递；facade 会覆盖所有
 * UI 入参中的同名字段，因此 renderer/mobile 不能伪造可信连接模式。
 */
export function readTrustedLCodeAgentV4Connection(
  value: unknown,
): LCodeAgentV4ConnectionContext | null {
  if (typeof value !== "object" || value === null) return null;
  const context = (value as TrustedConnectionCarrier)[TRUSTED_CONNECTION_FIELD];
  if (!context || typeof context.connectionId !== "string") return null;
  if (
    context.clientMode !== "desktop-continuous" &&
    context.clientMode !== "web-remote-replayable"
  ) {
    return null;
  }
  return connectionIdentity(context);
}

export function connectionIdentity(
  context: LCodeAgentV4ConnectionContext,
): LCodeAgentV4ConnectionContext {
  const { connectionId, clientMode } = context;
  // 转发端口与手机不能借用助手来源，否则主会话的人工纠偏将无法中断操作。
  if (
    context.role !== "trusted-host-relay" &&
    clientMode === "desktop-continuous" &&
    context.source === "desktop-assistant"
  ) {
    return { connectionId, clientMode, source: context.source };
  }
  return { connectionId, clientMode };
}

export function withTrustedConnection<T extends object>(
  value: T,
  context: LCodeAgentV4ConnectionContext,
): T {
  // 先覆盖调用方伪造的连接上下文，再清除旧版 RPC 的投递字段，不改动原请求。
  const forwarded = { ...value, [TRUSTED_CONNECTION_FIELD]: context };
  for (const field of ["connectionId", "clientMode", "deliveryProfile", "subscriberScope"]) {
    Reflect.deleteProperty(forwarded, field);
  }
  return forwarded;
}
