import { list, number, type Data } from "./providerAccountQuotaFields.js";
import { kiroBonusWindows } from "./providerAccountKiroBonus.js";

/** WorkBuddy 的固定汇总把周期赠额与预付钱包分开列出；同单位余额相加，不能同时作为硬限制。 */
export function providerPluginWindows(channel: string, value: unknown, now: number): Data[] {
  const windows = list(value);
  if (channel === "kiro") return kiroBonusWindows(windows, now);
  if (channel !== "workbuddy" && channel !== "workbuddy-ai") return windows;
  const cycle = windows.find((w) => w.name === "Credits" && w.unit === "credits");
  const wallet = windows.find((w) => w.name === "Prepaid credits" && w.unit === "credits");
  if (!cycle || !wallet) return windows;
  const amount = number(cycle.amount),
    limit = number(cycle.limit),
    balance = number(wallet.balance);
  if (
    amount === undefined ||
    limit === undefined ||
    balance === undefined ||
    limit <= 0 ||
    amount > limit
  )
    return windows;
  for (const field of ["models", "notModels", "includedModelIds", "excludedModelIds"])
    if (JSON.stringify(cycle[field]) !== JSON.stringify(wallet[field])) return windows;
  if ([cycle, wallet].some((w) => w.quality === "partial" || w.quality === "stale")) return windows;
  const total = limit + balance;
  if (!Number.isFinite(total)) return windows;
  const aggregate: Data = {
    ...cycle,
    name: "Available credits",
    remaining: total - amount,
    display: `${total - amount} credits`,
  };
  // 钱包只报告当前余额，没有历史消费或初始总量；聚合也只能保留可证明的余量。
  for (const field of ["amount", "limit", "used", "expiresAt"]) delete aggregate[field];
  return [
    aggregate,
    ...windows.map((w) => (w === cycle || w === wallet ? { ...w, kind: "informational" } : w)),
  ];
}
