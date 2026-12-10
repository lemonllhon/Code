import type { ProviderConfigObject } from "@lcode/provider";
import type { ProviderApiKeyQuota, ProviderApiQuotaAdapterId } from "@lcode/shared";

export interface ApiKeyQuotaParsedReading {
  readonly status: "ready" | "unknown" | "error";
  readonly currency?: string;
  readonly balance?: number;
  readonly grantedBalance?: number;
  readonly toppedUpBalance?: number;
  readonly used?: number;
  readonly remaining?: number;
  readonly limit?: number;
  readonly unit?: string;
  readonly resetAt?: string;
  readonly isFreeTier?: boolean;
  readonly available?: boolean;
  readonly display?: string;
  readonly error?: ProviderApiKeyQuota["error"];
}

export interface ApiKeyQuotaAdapter {
  readonly id: ProviderApiQuotaAdapterId;
  readonly url: string;
  headers(apiKey: string): Headers;
  parse(payload: unknown): ApiKeyQuotaParsedReading;
}

const finiteNonNegative = (value: unknown): number | undefined => {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+(?:\.\d+)?$/u.test(value.trim())
        ? Number(value.trim())
        : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};

const safeCurrency = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toUpperCase();
  return /^[A-Z]{2,8}$/u.test(trimmed) ? trimmed : undefined;
};

const safeIsoDate = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}/u.test(trimmed)) return undefined;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? new Date(parsed).toISOString() : undefined;
};

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function parseOrigin(baseURL: string | undefined, fallbackOrigin: string): string | undefined {
  if (!baseURL?.trim()) return fallbackOrigin;
  try {
    const parsed = new URL(baseURL.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}

function bearerHeaders(apiKey: string): Headers {
  return new Headers({
    authorization: `Bearer ${apiKey.trim()}`,
    accept: "application/json",
  });
}

function parseDeepSeek(payload: unknown): ApiKeyQuotaParsedReading {
  const root = asRecord(payload);
  const infos = Array.isArray(root.balance_infos) ? root.balance_infos.map(asRecord) : [];
  if (!infos.length && typeof root.is_available !== "boolean") {
    return { status: "error", error: "invalid_response" };
  }
  const primary =
    infos.find((entry) => finiteNonNegative(entry.total_balance) !== undefined) ?? infos[0];
  const currency = safeCurrency(primary?.currency);
  const balance = finiteNonNegative(primary?.total_balance);
  const grantedBalance = finiteNonNegative(primary?.granted_balance);
  const toppedUpBalance = finiteNonNegative(primary?.topped_up_balance);
  const available = typeof root.is_available === "boolean" ? root.is_available : undefined;
  const known =
    balance !== undefined || grantedBalance !== undefined || toppedUpBalance !== undefined;
  return {
    status: known ? "ready" : "unknown",
    ...(currency ? { currency, unit: currency } : {}),
    ...(balance !== undefined ? { balance, remaining: balance } : {}),
    ...(grantedBalance !== undefined ? { grantedBalance } : {}),
    ...(toppedUpBalance !== undefined ? { toppedUpBalance } : {}),
    ...(available !== undefined ? { available } : {}),
  };
}

function parseOpenRouter(payload: unknown): ApiKeyQuotaParsedReading {
  const root = asRecord(payload);
  const data = root.data && typeof root.data === "object" ? asRecord(root.data) : root;
  const limit = finiteNonNegative(data.limit);
  const remaining = finiteNonNegative(data.limit_remaining);
  const used = finiteNonNegative(data.usage);
  const isFreeTier = typeof data.is_free_tier === "boolean" ? data.is_free_tier : undefined;
  const resetAt = safeIsoDate(data.limit_reset);
  const known =
    limit !== undefined ||
    remaining !== undefined ||
    used !== undefined ||
    isFreeTier !== undefined;
  if (!known) return { status: "error", error: "invalid_response" };
  return {
    status: "ready",
    currency: "USD",
    unit: "USD",
    ...(remaining !== undefined ? { balance: remaining, remaining } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(used !== undefined ? { used } : {}),
    ...(resetAt ? { resetAt } : {}),
    ...(isFreeTier !== undefined ? { isFreeTier } : {}),
  };
}

function parseMoonshot(payload: unknown): ApiKeyQuotaParsedReading {
  const root = asRecord(payload);
  const data = root.data && typeof root.data === "object" ? asRecord(root.data) : root;
  const balance = finiteNonNegative(data.available_balance);
  const grantedBalance = finiteNonNegative(data.voucher_balance);
  const toppedUpBalance = finiteNonNegative(data.cash_balance);
  if (balance === undefined && grantedBalance === undefined && toppedUpBalance === undefined) {
    return { status: "error", error: "invalid_response" };
  }
  return {
    status: "ready",
    currency: "CNY",
    unit: "CNY",
    ...(balance !== undefined ? { balance, remaining: balance } : {}),
    ...(grantedBalance !== undefined ? { grantedBalance } : {}),
    ...(toppedUpBalance !== undefined ? { toppedUpBalance } : {}),
  };
}

function parseSiliconFlow(payload: unknown): ApiKeyQuotaParsedReading {
  const root = asRecord(payload);
  const data = root.data && typeof root.data === "object" ? asRecord(root.data) : root;
  const total = finiteNonNegative(data.totalBalance);
  const granted = finiteNonNegative(data.balance);
  const charge = finiteNonNegative(data.chargeBalance);
  const balance = total ?? granted ?? charge;
  if (balance === undefined) return { status: "error", error: "invalid_response" };
  return {
    status: "ready",
    currency: "CNY",
    unit: "CNY",
    balance,
    remaining: balance,
    ...(granted !== undefined ? { grantedBalance: granted } : {}),
    ...(charge !== undefined ? { toppedUpBalance: charge } : {}),
  };
}

/** 仅按明确模板 ID 或可验证官方域名匹配官方只读余额接口，不对未知 API 猜测路径。 */
export function resolveApiKeyQuotaAdapter(
  providerId: string,
  config: ProviderConfigObject,
  templateId?: string,
): ApiKeyQuotaAdapter | null {
  const baseURL = config.api?.baseUrl ?? undefined;
  let host = "";
  if (baseURL?.trim()) {
    try {
      host = new URL(baseURL.trim()).hostname.toLowerCase();
    } catch {
      return null;
    }
  }
  const normalizedId = providerId.trim().toLowerCase();
  const normalizedTemplate = templateId?.trim().toLowerCase() ?? "";

  if (
    normalizedTemplate === "deepseek" ||
    normalizedId === "deepseek" ||
    host === "api.deepseek.com" ||
    host.endsWith(".deepseek.com")
  ) {
    const origin = parseOrigin(baseURL, "https://api.deepseek.com");
    if (!origin) return null;
    return {
      id: "deepseek",
      url: `${origin}/user/balance`,
      headers: bearerHeaders,
      parse: parseDeepSeek,
    };
  }
  if (
    normalizedTemplate === "openrouter" ||
    normalizedId === "openrouter" ||
    host === "openrouter.ai" ||
    host.endsWith(".openrouter.ai")
  ) {
    const origin = parseOrigin(baseURL, "https://openrouter.ai");
    if (!origin) return null;
    return {
      id: "openrouter",
      url: `${origin}/api/v1/key`,
      headers: bearerHeaders,
      parse: parseOpenRouter,
    };
  }
  if (
    normalizedTemplate === "moonshot-kimi" ||
    normalizedId === "moonshot-kimi" ||
    host === "api.moonshot.cn" ||
    host === "api.moonshot.ai"
  ) {
    const origin = parseOrigin(baseURL, "https://api.moonshot.cn");
    if (!origin) return null;
    return {
      id: "moonshot",
      url: `${origin}/v1/users/me/balance`,
      headers: bearerHeaders,
      parse: parseMoonshot,
    };
  }
  if (
    normalizedTemplate === "siliconflow" ||
    normalizedId === "siliconflow" ||
    host === "api.siliconflow.cn" ||
    host === "api.siliconflow.com"
  ) {
    const origin = parseOrigin(baseURL, "https://api.siliconflow.cn");
    if (!origin) return null;
    return {
      id: "siliconflow",
      url: `${origin}/v1/user/info`,
      headers: bearerHeaders,
      parse: parseSiliconFlow,
    };
  }
  return null;
}
