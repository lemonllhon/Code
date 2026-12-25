import type { ProviderAccountQuotaWindow } from "@lcode/shared";
import {
  record,
  list,
  number,
  label,
  date,
  windowOf,
  finish,
  type Data,
  type QuotaReading,
} from "./providerAccountQuotaFields.js";

export function codex(raw: Data, now: number): QuotaReading {
  const rate = record(raw.rate_limit),
    windows: ProviderAccountQuotaWindow[] = [];
  for (const key of ["primary_window", "secondary_window"]) {
    const w = record(rate[key]);
    if (!Object.keys(w).length) continue;
    const span = number(w.limit_window_seconds);
    const name =
      span && span % 86400 === 0
        ? `${span / 86400} days`
        : span && span % 3600 === 0
          ? `${span / 3600} hours`
          : "Allowance";
    windows.push(
      windowOf(
        key,
        name,
        {
          kind: "rate",
          used: w.used_percent,
          resetsAt: w.reset_at,
          resetSecs: w.reset_after_seconds,
        },
        now,
      ),
    );
  }
  const hasRateWindow = windows.some((window) => window.usedPercent !== undefined);
  const credits = record(raw.credits),
    balance = number(credits.balance);
  if (credits.unlimited === true) windows.push({ id: "credits", name: "Credits", unlimited: true });
  else if (balance !== undefined)
    // 余额是恢复证明，不替代套餐限额；保留数值，禁止从展示字符串猜测充值。
    windows.push({ id: "credits", name: "Credits", remaining: balance, kind: "informational" });
  const resetCredits = record(raw.resetCredits);
  const available =
    number(resetCredits.available_count) ??
    number(record(raw.rate_limit_reset_credits).available_count);
  if (available !== undefined) {
    const expiresAt = list(resetCredits.credits)
      .filter((credit) => credit.status === "available")
      .map((credit) => date(credit.expires_at))
      .filter((value): value is string => value !== undefined && Date.parse(value) > now)
      .sort()[0];
    windows.push({
      id: "reset-credits",
      name: "Rate limit resets",
      remaining: available,
      unit: "resets",
      ...(expiresAt ? { expiresAt } : {}),
    });
  }
  const cap = record(record(raw.spend_control).individual_limit);
  // 厂商的展示百分比经过舍入，缺失金额不能证明已用尽。
  const limit = number(cap.limit),
    used = number(cap.used);
  if (!hasRateWindow && limit !== undefined && limit > 0 && used !== undefined)
    windows.push(
      windowOf(
        "spend-cap",
        "Workspace spending limit",
        {
          kind: "budget",
          amount: used,
          limit,
          unit: cap.unit,
          resetsAt: cap.reset_at,
          resetSecs: cap.reset_after_seconds,
        },
        now,
      ),
    );
  // 用量展示可能与实际准入不一致。只有同一次读取的两个布尔标记互相印证，才采纳厂商裁决。
  const explicit =
    hasRateWindow && typeof rate.allowed === "boolean" && rate.limit_reached === !rate.allowed;
  return {
    ...finish(
      windows,
      label(raw.plan_type),
      balance !== undefined ? `${balance} credits` : undefined,
    ),
    ...(explicit ? { rateLimitAllowed: rate.allowed as boolean } : {}),
  };
}
export function copilot(raw: Data, now: number): QuotaReading {
  const snapshots = record(raw.quota_snapshots),
    windows: ProviderAccountQuotaWindow[] = [];
  for (const [id, name] of [
    ["chat", "Chat requests"],
    ["completions", "Completions"],
    ["premium_interactions", "Premium requests"],
  ]) {
    const w = record(snapshots[id!]);
    if (!Object.keys(w).length) continue;
    const ent = number(w.entitlement),
      left = number(w.quota_remaining),
      remaining = number(w.percent_remaining);
    const exhaustedPool =
      id === "premium_interactions" && w.unlimited === true && w.has_quota === false;
    const unlimited = w.unlimited === true && !exhaustedPool;
    // 显式有限零上限仍是额度事实；缺少 remaining 才是不完整，不能直接删窗让调度失去限制。
    const used = ent !== undefined && left !== undefined ? Math.max(0, ent - left) : undefined;
    windows.push(
      windowOf(
        id!,
        name!,
        {
          kind: unlimited ? undefined : "budget",
          resetMode: unlimited ? undefined : "fixed",
          unlimited,
          used: exhaustedPool
            ? 100
            : ent && used !== undefined
              ? (100 * used) / ent
              : remaining !== undefined
                ? Math.max(0, 100 - remaining)
                : undefined,
          // unlimited 的 entitlement/quota_remaining 是上游占位值，展示为零限额会与“无限”矛盾。
          amount: unlimited ? undefined : used,
          remaining: unlimited ? undefined : left,
          limit: unlimited ? undefined : ent,
          unit:
            w.token_based_billing === true || raw.token_based_billing === true
              ? undefined
              : "requests",
          // quota_reset_at=0 是厂商占位值，不能挡住有效的账号级重置日期。
          resetsAt:
            date(w.quota_reset_at) ?? date(raw.quota_reset_date_utc) ?? date(raw.quota_reset_date),
        },
        now,
      ),
    );
  }
  const plans: Record<string, string> = {
    individual: "Pro",
    individual_pro: "Pro+",
    individual_max: "Max",
    individual_edu: "Education",
    business: "Business",
    enterprise: "Enterprise",
    free: "Free",
  };
  const plan =
    raw.access_type_sku === "free_educational_quota"
      ? "Education"
      : raw.access_type_sku === "free_limited_copilot"
        ? "Free"
        : (plans[String(raw.copilot_plan)] ?? label(raw.copilot_plan));
  return finish(windows, plan);
}
export function google(raw: Data, now: number): QuotaReading {
  const windows: ProviderAccountQuotaWindow[] = [];
  const add = (bucket: Data, id: string, name: string) => {
    if (bucket.disabled === true || windows.length >= 100) return;
    const remaining = number(bucket.remainingFraction);
    windows.push(
      windowOf(
        id,
        name,
        {
          kind: "rate",
          used: remaining === undefined ? undefined : (1 - Math.min(1, remaining)) * 100,
          resetsAt: bucket.resetTime,
          model: bucket.modelId,
        },
        now,
      ),
    );
  };
  const seen = new Set<string>();
  for (const [index, bucket] of list(raw.buckets).entries()) {
    const model = label(bucket.modelId);
    if (model?.endsWith("_vertex") || (model && seen.has(model))) continue;
    if (model) seen.add(model);
    add(bucket, model ? `model-${model}` : `bucket-${index}`, model ?? "Allowance");
  }
  return finish(windows, label(raw.plan));
}
