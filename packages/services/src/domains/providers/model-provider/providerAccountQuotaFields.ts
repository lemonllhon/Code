import type {
  ProviderAccountQuota,
  ProviderAccountQuotaWindow,
  ProviderAccountResetCard,
} from "@lcode/shared";

export type Data = Record<string, unknown>;
export type QuotaReading = Pick<
  ProviderAccountQuota,
  | "status"
  | "windows"
  | "rateLimitAllowed"
  | "plan"
  | "balance"
  | "error"
  | "partial"
  | "planExpiresAt"
  | "renewal"
  | "resetCards"
>;
export const record = (value: unknown): Data =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Data) : {};
export const list = (value: unknown): Data[] =>
  Array.isArray(value) ? value.slice(0, 100).map(record) : [];
export function number(value: unknown): number | undefined {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+(?:\.\d+)?$/u.test(value.trim())
        ? Number(value)
        : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}
// 厂商错误正文可夹带认证信息；只投影命名字段，文本仍拒绝凭据形式和控制字符。
export function label(value: unknown, max = 160): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (
    !text ||
    text.length > max ||
    [...text].some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) ||
    /https?:\/\/|bearer\s|cookie|authorization|(?:access|refresh)[_-]?token|password|secret|eyJ[\w-]+\.|[A-Za-z0-9_-]{60}/iu.test(
      text,
    )
  )
    return undefined;
  return text;
}
export function date(value: unknown): string | undefined {
  const n = number(value);
  const ms =
    n !== undefined
      ? n < 1e11
        ? n * 1000
        : n
      : typeof value === "string" && /^\d{4}-\d\d-\d\d(?:T.*)?$/u.test(value)
        ? Date.parse(value)
        : NaN;
  return Number.isFinite(ms) && ms > 0 && ms <= 253402300799999
    ? new Date(ms).toISOString()
    : undefined;
}
const RESET_CARD_ID_MAX = 200;
const RESET_CARD_SECRET_RE = /https?:\/\/|bearer\s|cookie|authorization|eyJ[\w-]+\./iu;
/**
 * 保留插件返回的可消费重置卡列表（含厂商 card id，magpie fd092301b / #10151）。
 * id 仅 trim 后保留；超过 200 字符或含控制/格式字符直接丢弃，严禁截断以免撞名另一张卡。
 */
export function parseResetCards(value: unknown): ProviderAccountResetCard[] | undefined {
  const each = list(record(value).each);
  if (!each.length) return undefined;
  const cards: ProviderAccountResetCard[] = [];
  for (const item of each) {
    const rawId = typeof item.id === "string" ? item.id.trim() : "";
    const id =
      rawId &&
      rawId.length <= RESET_CARD_ID_MAX &&
      !/[\p{Cc}\p{Cf}]/u.test(rawId) &&
      !RESET_CARD_SECRET_RE.test(rawId)
        ? rawId
        : undefined;
    const until = date(item.until);
    const window = item.window === "fiveHour" || item.window === "weekly" ? item.window : undefined;
    if (!id && !until && !window) continue;
    cards.push({
      ...(id ? { id } : {}),
      ...(until ? { until } : {}),
      ...(window ? { window } : {}),
    });
  }
  if (!cards.length) return undefined;
  cards.sort((a, b) => {
    const ta = a.until ? Date.parse(a.until) : Number.POSITIVE_INFINITY;
    const tb = b.until ? Date.parse(b.until) : Number.POSITIVE_INFINITY;
    return ta - tb;
  });
  return cards;
}
function reset(value: unknown, seconds: unknown, now: number): string | undefined {
  const at = date(value),
    after = number(seconds);
  return (
    at ??
    (after !== undefined && after <= 315360000
      ? new Date(now + after * 1000).toISOString()
      : undefined)
  );
}
export function windowOf(
  id: string,
  name: string,
  value: Data,
  now: number,
): ProviderAccountQuotaWindow {
  const used = number(value.amount),
    limit = number(value.limit);
  const scopes: Partial<Pick<ProviderAccountQuotaWindow, "includedModelIds" | "excludedModelIds">> =
    {};
  let invalidScope = false;
  for (const key of ["includedModelIds", "excludedModelIds"] as const) {
    if (!Object.hasOwn(value, key)) continue;
    const ids = value[key];
    if (!Array.isArray(ids) || ids.length > 100 || ids.some((id) => !label(id))) {
      // 非法范围不能被清空后变成全模型的可信读数；保留 partial 使原唯一 probe 管理未知范围。
      invalidScope = true;
      continue;
    }
    scopes[key] = ids.map((id) => label(id)!);
  }
  const remaining =
    number(value.remaining) ??
    (used !== undefined && limit !== undefined ? Math.max(0, limit - used) : undefined);
  const percent =
    value.unlimited === true
      ? undefined
      : (number(value.used) ??
        (used !== undefined && limit !== undefined && limit > 0
          ? (100 * used) / limit
          : undefined));
  return {
    id,
    name,
    ...(value.kind === "rate" ||
    value.kind === "budget" ||
    value.kind === "expiring-balance" ||
    value.kind === "informational" ||
    value.kind === "unknown"
      ? { kind: value.kind }
      : {}),
    ...(label(value.instanceId) ? { instanceId: label(value.instanceId) } : {}),
    ...(typeof value.stableId === "boolean" ? { stableId: value.stableId } : {}),
    ...(label(value.quotaPoolId) ? { quotaPoolId: label(value.quotaPoolId) } : {}),
    ...(value.scope === "account" ||
    value.scope === "organization" ||
    value.scope === "model" ||
    value.scope === "shared" ||
    value.scope === "unknown"
      ? { scope: value.scope }
      : {}),
    ...(value.resetMode === "fixed" ||
    value.resetMode === "rolling" ||
    value.resetMode === "none" ||
    value.resetMode === "unknown"
      ? { resetMode: value.resetMode }
      : {}),
    ...scopes,
    ...(invalidScope
      ? { quality: "partial" as const }
      : value.quality === "fresh" || value.quality === "partial" || value.quality === "stale"
        ? { quality: value.quality }
        : {}),
    ...(date(value.expiresAt) ? { expiresAt: date(value.expiresAt) } : {}),
    ...(number(value.carryoverAmount) !== undefined
      ? { carryoverAmount: number(value.carryoverAmount) }
      : {}),
    ...(number(value.expiringAmount) !== undefined
      ? { expiringAmount: number(value.expiringAmount) }
      : {}),
    ...(date(value.expiringAt) ? { expiringAt: date(value.expiringAt) } : {}),
    ...(percent !== undefined
      ? { usedPercent: Math.min(100, percent), remainingPercent: Math.max(0, 100 - percent) }
      : {}),
    ...(used !== undefined ? { used } : {}),
    ...(remaining !== undefined ? { remaining } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(label(value.unit, 40) ? { unit: label(value.unit, 40) } : {}),
    ...(label(value.display) ? { display: label(value.display) } : {}),
    ...(value.unlimited === true ? { unlimited: true } : {}),
    ...(reset(value.resetsAt, value.resetSecs, now)
      ? { resetAt: reset(value.resetsAt, value.resetSecs, now) }
      : {}),
    ...(label(value.model) ? { modelId: label(value.model) } : {}),
    ...(label(value.pool) ? { pool: label(value.pool) } : {}),
  };
}

export function finish(
  windows: ProviderAccountQuotaWindow[],
  plan?: string,
  balance?: string,
): QuotaReading {
  const known =
    !!balance ||
    windows.some(
      (w) =>
        w.unlimited ||
        w.usedPercent !== undefined ||
        w.used !== undefined ||
        w.remaining !== undefined ||
        w.limit !== undefined ||
        w.display,
    );
  return {
    status: known ? "ready" : "unknown",
    windows,
    ...(plan ? { plan } : {}),
    ...(balance ? { balance } : {}),
  };
}
