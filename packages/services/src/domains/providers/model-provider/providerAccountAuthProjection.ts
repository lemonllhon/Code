import { createHash } from "node:crypto";
import type { ProviderAccountQuota } from "@lcode/shared";
import type { StoredAccount } from "./providerAccountStoreSchema.js";

/** Claude 30 天登录态提前预警窗口：提前 7 天（含已到期）提示，避免静态刷新链到期前无感知断线（magpie 2750797e1）。 */
export const CLAUDE_SIGNIN_WARN_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** Claude Code 的访问令牌偏斜阈值：若 access_token 到期晚于 refreshTokenExpiresAt 超 3 天，则忽略该截止时间。 */
export const CLAUDE_SIGNIN_SKEW_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_EPOCH_MS = 253402300799999;

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asNonEmptyString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asPositiveTimestampMs(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > MAX_EPOCH_MS) {
    return undefined;
  }
  return value;
}

function decodeJwtPayload(token: string): Record<string, unknown> {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return {};
  try {
    return asRecord(JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")));
  } catch {
    return {};
  }
}

/**
 * 动态投影 Claude 账号的登录到期预警时间（绝不落盘缓存，绝不外泄令牌）。
 * 仅在账号未标记 expired、refreshToken 存在、通过 3 天偏斜校验且距到期 <= 7 天（含已到期）时返回 ISO 字符串。
 */
export function resolveClaudeSignInExpiresAt(
  account: Pick<StoredAccount, "channelId" | "authorizationStatus" | "grant">,
  now = Date.now(),
): string | undefined {
  if (account.channelId !== "claude" || account.authorizationStatus === "expired") return undefined;
  const grant = asRecord(account.grant);
  const oauth = asRecord(asRecord(grant.claudeCredentials).claudeAiOauth);
  if (!asNonEmptyString(oauth.refreshToken)) return undefined;
  const refreshExpiresAt = asPositiveTimestampMs(oauth.refreshTokenExpiresAt);
  if (refreshExpiresAt === undefined) return undefined;
  const accessExpiresAt = asPositiveTimestampMs(oauth.expiresAt);
  if (accessExpiresAt !== undefined && accessExpiresAt > refreshExpiresAt + CLAUDE_SIGNIN_SKEW_MS) {
    return undefined;
  }
  if (refreshExpiresAt - now > CLAUDE_SIGNIN_WARN_WINDOW_MS) return undefined;
  return new Date(refreshExpiresAt).toISOString();
}

/** 读取 Codex 账号所属的 ChatGPT 工作区标识（仅在 Host 内部使用，绝不外发至 UI 或 DTO）。 */
function resolveCodexWorkspaceId(grant: Record<string, unknown>): string {
  const direct = asNonEmptyString(grant.accountId);
  if (direct) return direct;
  const idToken = asNonEmptyString(grant.idToken) || asNonEmptyString(grant.id_token);
  if (!idToken) return "";
  const claims = decodeJwtPayload(idToken);
  const auth = asRecord(claims["https://api.openai.com/auth"]);
  return asNonEmptyString(auth.chatgpt_account_id);
}

/**
 * 同工作区多席位 ChatGPT/Codex 余额去重池（magpie f11531ca0）：
 * 仅当 >= 2 个启用 codex 账号属于同一工作区时，返回单向不透明哈希池 ID，避免多席位把同一工作区余额重复相加，
 * 同时确保原始 chatgpt_account_id 绝不出现在任何额度 DTO 中。
 */
export function resolveCodexCreditsPool(
  account: Pick<StoredAccount, "connectionId" | "channelId" | "enabled" | "grant">,
  allAccounts: readonly Pick<StoredAccount, "connectionId" | "channelId" | "enabled" | "grant">[],
): string | undefined {
  if (account.channelId !== "codex" || !account.enabled) return undefined;
  const workspaceId = resolveCodexWorkspaceId(asRecord(account.grant));
  if (!workspaceId) return undefined;
  const seats = new Set<string>();
  for (const candidate of allAccounts) {
    if (candidate.channelId !== "codex" || !candidate.enabled) continue;
    if (resolveCodexWorkspaceId(asRecord(candidate.grant)) === workspaceId) {
      seats.add(candidate.connectionId);
    }
  }
  if (seats.size < 2) return undefined;
  return (
    "codex-pool-" +
    createHash("sha256")
      .update(`lcode-codex-credits-pool\0${workspaceId}`)
      .digest("hex")
      .slice(0, 16)
  );
}

/** 在 Host 返回额度前动态附着 Claude 过期预警与 Codex 共享余额池标识，绝不篡改原始缓存对象。 */
export function enrichProviderAccountQuota(
  quota: ProviderAccountQuota,
  account: StoredAccount,
  allAccounts: readonly StoredAccount[],
  now = Date.now(),
): ProviderAccountQuota {
  const signInExpiresAt = resolveClaudeSignInExpiresAt(account, now);
  const hasCreditsBalance =
    Boolean(quota.balance?.trim()) ||
    quota.windows.some((window) => window.id === "credits" && window.remaining !== undefined);
  const creditsPool = hasCreditsBalance ? resolveCodexCreditsPool(account, allAccounts) : undefined;
  const next: ProviderAccountQuota = { ...quota };
  if (signInExpiresAt) next.signInExpiresAt = signInExpiresAt;
  else delete next.signInExpiresAt;
  if (creditsPool) next.creditsPool = creditsPool;
  else delete next.creditsPool;
  return next;
}
