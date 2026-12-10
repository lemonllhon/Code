import { date, number, type Data } from "./providerAccountQuotaFields.js";

/** 固定插件的 ACTIVE 分支才证明奖励可用；原 Quotas 拥有事实，此处只生成一次读取的执行视图。 */
export function kiroBonusWindows(windows: Data[], now: number): Data[] {
  const pools = windows.filter(
    (w) =>
      w.__lcodeKiroBonusPool === true &&
      w.aside === true &&
      w.unit === "credits" &&
      Number(w.span) > 0,
  );
  if (
    !pools.length ||
    pools.some(
      (w) =>
        number(w.amount) === undefined ||
        number(w.limit) === undefined ||
        Number(w.amount) < Number(w.limit) ||
        w.quality === "partial" ||
        w.quality === "stale",
    )
  )
    return windows;
  const bonuses = windows.filter(
    (w) =>
      w.__lcodeKiroBonusActive === true &&
      w.unit === "credits" &&
      w.quality !== "partial" &&
      w.quality !== "stale" &&
      number(w.amount) !== undefined &&
      number(w.limit) !== undefined &&
      Number(w.limit) > Number(w.amount) &&
      (!w.runsOutAt || (date(w.runsOutAt) !== undefined && Date.parse(date(w.runsOutAt)!) > now)),
  );
  if (!bonuses.length) return windows;
  const remaining = bonuses.reduce((sum, w) => sum + Number(w.limit) - Number(w.amount), 0);
  if (!Number.isFinite(remaining)) return windows;
  const expiries = bonuses
    .map((w) => date(w.runsOutAt))
    .filter((at): at is string => at !== undefined)
    .sort();
  // 月额度耗尽后实际消费奖励。曾把两者都当硬限制，奖励剩余也被错误阻断；只旁置已证明的同单位分支。
  // 存在明确到期时间时标记为 expiring-balance，让到期优先策略可识别真实不可结转奖励包。
  return [
    {
      id: "kiro-bonus-pool",
      name: "Available bonus credits",
      kind: expiries[0] ? "expiring-balance" : "budget",
      unit: "credits",
      remaining,
      ...(expiries[0] ? { expiresAt: expiries[0] } : {}),
    },
    ...windows.map((w) =>
      pools.includes(w) || typeof w.__lcodeKiroBonusActive === "boolean"
        ? { ...w, kind: "informational" }
        : w,
    ),
  ];
}
