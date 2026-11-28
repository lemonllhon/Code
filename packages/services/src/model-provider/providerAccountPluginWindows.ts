import { list, number, type Data } from "./providerAccountQuotaFields.js";
import { kiroBonusWindows } from "./providerAccountKiroBonus.js";

const creditWindow = (windows: Data[], name: string) =>
  windows.find((window) => window.name === name && window.unit === "credits");

function sameCreditScope(first: Data, second: Data): boolean {
  return [
    "models",
    "notModels",
    "includedModelIds",
    "excludedModelIds",
    "model",
    "scope",
    "quotaPoolId",
    "pool",
  ].every((field) => JSON.stringify(first[field]) === JSON.stringify(second[field]));
}

/** WorkBuddy 的分项可以合用；只让同模型、同计费作用域的已验证总池参与准入。 */
export function providerPluginWindows(channel: string, value: unknown, now: number): Data[] {
  const windows = list(value);
  if (channel === "kiro") return kiroBonusWindows(windows, now);
  if (channel !== "workbuddy" && channel !== "workbuddy-ai") return windows;

  const cycle = creditWindow(windows, "Credits");
  const extra = creditWindow(windows, "Extra credits");
  const total = creditWindow(windows, "Total credits");
  const split =
    cycle?.aside === true &&
    extra?.aside === true &&
    total !== undefined &&
    sameCreditScope(cycle, total) &&
    sameCreditScope(extra, total);
  const components = new Set(split ? [cycle, extra] : []);
  const base = split ? total : extra ? undefined : cycle;
  const wallet = creditWindow(windows, "Prepaid credits");
  const makeInformational = (window: Data) =>
    components.has(window) ? { ...window, kind: "informational" } : window;

  if (!base || !wallet || !sameCreditScope(base, wallet))
    return split ? windows.map(makeInformational) : windows;

  const amount = number(base.amount);
  const limit = number(base.limit);
  const balance = number(wallet.balance);
  if (
    amount === undefined ||
    limit === undefined ||
    balance === undefined ||
    limit <= 0 ||
    amount > limit ||
    [base, wallet].some((window) => window.quality === "partial" || window.quality === "stale")
  )
    return windows.map(makeInformational);
  const available = limit - amount + balance;
  if (!Number.isFinite(available)) return windows.map(makeInformational);

  const aggregate: Data = {
    ...base,
    name: "Available credits",
    remaining: available,
    display: available + " credits",
  };
  // 钱包只有当前余额，合计不能反推出初始总量、使用率或统一失效时间。
  for (const field of ["amount", "limit", "used", "expiresAt"]) delete aggregate[field];
  components.add(base).add(wallet);
  return [aggregate, ...windows.map(makeInformational)];
}
