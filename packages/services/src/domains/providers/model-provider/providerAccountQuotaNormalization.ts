import {
  readAntigravityAccountIssue,
  type ProviderAccountQuota,
  type ProviderAccountQuotaWindow,
} from "@lcode/shared";
import {
  record,
  list,
  number,
  label,
  date,
  parseResetCards,
  windowOf,
  finish,
  type Data,
  type QuotaReading,
} from "./providerAccountQuotaFields.js";
import { codex, copilot, google } from "./providerAccountNativeQuotas.js";
import { providerPluginWindows } from "./providerAccountPluginWindows.js";
export type { QuotaReading } from "./providerAccountQuotaFields.js";

function pluginWindow(
  channel: string,
  value: Data,
  billingPath?: unknown,
  qoderTotal = false,
): Data {
  // Factory/Cursor/Devin 等固定插件同样使用 models/notModels；canonical 的存在性优先，不能将非法值回退为更宽权限。
  const scoped = { ...value };
  // 固定 WorkBuddy 钱包没有总量；数值余额是事实，不能伪造分母或从 display 解析。
  if (channel === "workbuddy" || channel === "workbuddy-ai") {
    if (number(value.balance) !== undefined) scoped.remaining = number(value.balance);
    if (date(value.runsOutAt)) scoped.expiringAt = date(value.runsOutAt);
    if (date(value.resetsAt) && number(value.outlasts) !== undefined)
      scoped.carryoverAmount = number(value.outlasts);
    if (number(value.runsOut) !== undefined) scoped.expiringAmount = number(value.runsOut);
  }
  for (const [canonical, legacy] of [
    ["includedModelIds", "models"],
    ["excludedModelIds", "notModels"],
  ] as const)
    if (!Object.hasOwn(value, canonical) && Object.hasOwn(value, legacy))
      scoped[canonical] = value[legacy];
  if (value.aside !== true) return scoped;
  // agy 未匹配到模型目录时会省略 models。单组耗尽不能拦截整个账号，
  // 即使 windowOf 过滤了不宜展示的池名，原始分组事实仍然有效。
  if (
    channel === "antigravity-cli" &&
    typeof value.pool === "string" &&
    value.pool.trim() &&
    value.scope === undefined &&
    value.quotaPoolId === undefined &&
    value.model === undefined &&
    scoped.includedModelIds === undefined &&
    scoped.excludedModelIds === undefined
  )
    return { ...scoped, kind: "informational" };
  // 角色由固定 Cursor hook 的计费分支提供；任意 aside 仍不具有放宽权限。
  if (channel === "cursor" && ["included", "on-demand"].includes(String(value.billingRole)))
    return { ...scoped, kind: "informational" };
  const name = typeof value.name === "string" ? value.name : "";
  const zcode = channel === "bigmodel" || channel === "zai";
  const hint =
    channel === "cline" &&
    name === "Credits" &&
    number(value.used) === 0 &&
    typeof value.display === "string" &&
    number(value.amount) === undefined &&
    number(value.limit) === undefined;
  // aside 是各固定 hook 的显示契约：Factory 已确认可用 extra，Cursor 已切到 On-demand；Grok/Devin 的 aside 仍是真实额度。
  const informational =
    hint ||
    // Qoder 0.2.45 仅为同单位顺序池提供权威 Total；独立限制和未知 aside 不旁置。
    (["qoder", "qoder-cn", "qoder-team"].includes(channel) &&
      qoderTotal &&
      (value.__lcodeSequentialCredits === true ||
        ["Credits", "Add-on credits", "Shared credits"].includes(name))) ||
    zcode ||
    (channel === "factory" &&
      (name === "Extra usage" || /^(?:Droid Core · )?(?:5 hours|7 days|30 days)$/u.test(name))) ||
    (channel === "cursor" &&
      (["Cursor Models", "Other Models", "Total", "Grok Bot", "Grok Bot (trial)"].includes(name) ||
        // 旧适配器可能为有限 On-demand 也设置 aside；只有无上限提示才可旁置，不能丢掉真实 cap。
        (name === "On-demand" &&
          (value.unlimited === true ||
            (number(value.used) === 0 &&
              typeof value.display === "string" &&
              number(value.amount) === undefined &&
              number(value.limit) === undefined))))) ||
    ((channel === "minimax-code" || channel === "minimax-code-global") &&
      name.includes(" · ") &&
      !/^general · /iu.test(name)) ||
    // MiMo 可在运行时切到 Token Plan；只有原 driver 明示 App 主路径时，独立 key 额度才是旁注。
    (channel === "mimo-app" && billingPath === "app" && name === "Token Plan · API key");
  if (!informational) return scoped;
  const placeholder =
    number(value.used) === 0 &&
    typeof value.display === "string" &&
    number(value.amount) === undefined &&
    number(value.limit) === undefined;
  return { ...scoped, ...(placeholder ? { used: undefined } : {}), kind: "informational" };
}
/** Only known numeric/label fields leave Host; raw payloads, account identities and errors never do. */
export function normalizeProviderAccountQuota(
  channel: string,
  value: unknown,
  now: number,
): QuotaReading {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return { status: "error", windows: [], error: "invalid_response" };
  const raw = { ...record(value) };
  // 供应商重置卡只能显式消费，卡数作为信息行，绝不参与路由容量。
  if (channel === "minimax-code" || channel === "minimax-code-global") {
    const resets = record(raw.resets);
    if (
      typeof resets.count === "number" &&
      Number.isSafeInteger(resets.count) &&
      resets.count > 0
    ) {
      raw.windows = [
        ...list(raw.windows),
        {
          id: "minimax-reset-cards",
          name: "Reset cards",
          kind: "informational",
          remaining: resets.count,
          unit: "cards",
          expiresAt: resets.until,
        },
      ];
    }
  }
  if (raw.status === "unsupported" || raw.supported === false)
    return { status: "unsupported", windows: [] };
  const result =
    channel === "codex"
      ? codex(raw, now)
      : channel === "copilot"
        ? copilot(raw, now)
        : channel === "gemini"
          ? google(raw, now)
          : finish(
              providerPluginWindows(channel, raw.windows, now).map((w, i) =>
                windowOf(
                  label(w.id) ?? `window-${i}`,
                  label(w.name) ?? "Allowance",
                  pluginWindow(
                    channel,
                    w,
                    raw.quotaBillingPath,
                    list(raw.windows).some(
                      (item) => item.name === "Total credits" && number(item.used) !== undefined,
                    ),
                  ),
                  now,
                ),
              ),
              label(raw.plan),
              label(raw.balance),
            );
  // Cline/MiniMax 的部分接口可失败；保留当次有效额度，不让旧缓存覆盖新的成功字段。
  if (raw.error && result.status !== "ready")
    return {
      status: "error",
      windows: [],
      error: readAntigravityAccountIssue(channel, raw.error) ?? "request_failed",
    };
  const incomplete = result.windows.some(
    (window) =>
      window.quality === "partial" ||
      window.quality === "stale" ||
      (!window.unlimited &&
        window.kind !== "informational" &&
        window.remaining === undefined &&
        window.usedPercent === undefined),
  );
  // 旧接口只有 root partial 且所有读数完整时，无法确认失败是否影响这些窗口；仍沿用原保守策略。
  // 混合缺数字或明确组件 error 则逐窗判断，不能把已证实耗尽的成功窗口降成一次探测。
  const legacyPartial = raw.partial === true && !raw.error && !incomplete;
  const windows = result.windows.map((window) => ({
    ...window,
    ...(!window.unlimited &&
    window.kind !== "informational" &&
    window.remaining === undefined &&
    window.usedPercent === undefined
      ? { quality: "partial" as const }
      : window.quality === undefined && !legacyPartial
        ? { quality: "fresh" as const }
        : {}),
  }));
  const planExpiresAt = date(raw.until);
  const resetCards = parseResetCards(raw.resets);
  return {
    ...result,
    windows,
    ...(raw.error || raw.partial === true || incomplete ? { partial: true } : {}),
    ...(planExpiresAt ? { planExpiresAt } : {}),
    ...(raw.renew === "auto" || raw.renew === "off" ? { renewal: raw.renew } : {}),
    ...(resetCards ? { resetCards } : {}),
  };
}

export function lastSuccessfulReading(
  previous?: ProviderAccountQuota,
): Partial<ProviderAccountQuota> {
  if (!previous?.checkedAt) return {};
  // 失败只能回显同一账号上一份成功事实，账期和部分成功标记须与其窗口一起保留。
  const { windows, checkedAt, plan, balance, partial, planExpiresAt, renewal, resetCards } =
    previous;
  return {
    windows: windows.map((window) => ({ ...window, quality: "stale" as const })),
    checkedAt,
    stale: true,
    ...(plan ? { plan } : {}),
    ...(balance ? { balance } : {}),
    ...(partial ? { partial } : {}),
    ...(planExpiresAt ? { planExpiresAt } : {}),
    ...(renewal ? { renewal } : {}),
    ...(resetCards ? { resetCards } : {}),
  };
}

export function windowSource(window: ProviderAccountQuotaWindow): string {
  // 沿用原窗口身份，只比较原来源字段；不制造新 resource id、账期或覆盖水位。
  return JSON.stringify([
    /^window-|^group-|^bucket-/u.test(window.id) ? window.name : undefined,
    window.unit,
    window.pool,
    window.modelId,
    window.scope,
    window.quotaPoolId,
    window.includedModelIds,
    window.excludedModelIds,
  ]);
}

export function retainPartialWindows(
  reading: ReturnType<typeof normalizeProviderAccountQuota>,
  previous?: ProviderAccountQuota,
): ReturnType<typeof normalizeProviderAccountQuota> {
  if (reading.status === "error" || reading.status === "unsupported") return reading;
  let partial = reading.partial === true;
  const windows: ProviderAccountQuotaWindow[] = [];
  const conflicts = new Set<string>();
  for (const window of reading.windows) {
    const index = windows.findIndex((current) => current.id === window.id);
    if (index < 0) windows.push(window);
    else {
      // 重复 id 的提示/无限行可能遮住真实限制；保留原 resource id，去掉矛盾权限并交给原独占探测。
      partial = true;
      conflicts.add(window.id);
      const first = windows[index]!;
      windows[index] = {
        id: first.id,
        name: first.name,
        ...(first.unit ? { unit: first.unit } : {}),
        kind: "unknown",
        quality: "partial",
      };
    }
  }
  for (const prior of previous?.checkedAt ? previous.windows : []) {
    if (
      conflicts.has(prior.id) ||
      prior.unlimited ||
      prior.kind === "informational" ||
      prior.id === "reset-credits"
    )
      continue;
    const index = windows.findIndex((window) => window.id === prior.id);
    // 部分结果换了来源不能覆盖原事实；完整权威读取必须接受套餐/模型成员变化，避免旧来源永久阻断恢复。
    if (partial && index >= 0 && windowSource(windows[index]!) !== windowSource(prior)) {
      partial = true;
      windows[index] = { ...prior, quality: "stale" };
    }
  }
  // 来源冲突也属于部分读取；将本次遗漏的原限制事实一并保留，恢复仍走同一缓存和退避。
  if (partial && previous?.checkedAt)
    for (const prior of previous.windows)
      if (
        !prior.unlimited &&
        prior.kind !== "informational" &&
        prior.id !== "reset-credits" &&
        !windows.some((window) => window.id === prior.id)
      )
        windows.push({ ...prior, quality: "stale" });
  if (windows.length > 100) {
    // DTO 有界时优先保留原限制事实；新显示行可以在下一次完整读取恢复。
    const retained = windows.filter((window) => window.quality === "stale");
    return {
      ...reading,
      partial: true,
      windows: [...retained, ...windows.filter((window) => window.quality !== "stale")].slice(
        0,
        100,
      ),
    };
  }
  return { ...reading, ...(partial ? { partial: true } : {}), windows };
}
