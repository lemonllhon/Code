import { replacePinned, replacePinnedRegion } from "./vendor-source-patch.mjs";

// 积分包可能跨过套餐重置日，按包的有效期和剩余量计算可结转的金额。
export function patchWorkBuddyCarryover(source) {
  source = replacePinnedRegion(
    source,
    "function runsOutOf(",
    "// cycleOf is",
    `function runsOutOf(sum, packages, now = Date.now(), only = () => true, site = null) {
  let at = 0, amount = 0
  for (const { left, end } of lapsing(sum, packages, only, site)) {
    if (end <= now) continue
    if (!at || end < at) at = end, amount = left
    else if (end === at) amount += left
  }
  return at ? { runsOutAt: new Date(at).toISOString(), runsOut: amount } : null
}

function outlastsOf(sum, packages, by, only = () => true, site = null) {
  if (!(by > 0)) return 0
  let n = 0
  for (const { left, end } of lapsing(sum, packages, only, site)) if (end > by) n += left
  return n
}

function lapsing(sum, packages, only, site) {
  const counted = new Set((sum?.Packages ?? []).map((p) => p?.PackageCode))
  if (site) for (const c of site.ai ? [...EXTRA_CODES, ...EXTRA_AI] : EXTRA_CODES) counted.add(c)
  const out = []
  for (const p of packages ?? []) {
    if (!counted.has(p?.PackageCode) || !only(p?.PackageCode) || p?.PackageCode === DAILY_CODE || String(p?.CapacityType) === SLICE) continue
    const left = capacity(p?.CycleCapacityRemainPrecise ?? p?.CycleCapacityRemain)
    if (left > 0) out.push({ left, end: endOf(p) })
  }
  return out
}

`,
  );
  source = replacePinnedRegion(
    source,
    "function totalOf(",
    "// kindsOf is",
    `function totalOf(plan, extra, lasting = 0) {
  plan.aside = extra.aside = true
  const w = creditWindow("Total credits", { used: plan.amount + extra.amount, total: plan.limit + extra.limit })
  if (plan.resetsAt) w.resetsAt = plan.resetsAt
  if (plan.span) w.span = plan.span
  const at = (x) => (x.runsOutAt ? Date.parse(x.runsOutAt) : 0)
  const [a, b] = [at(plan), at(extra)]
  const soon = a > 0 && (!(b > 0) || a <= b) ? plan : b > 0 ? extra : null
  if (soon) Object.assign(w, { runsOutAt: soon.runsOutAt, runsOut: soon.runsOut + (a > 0 && a === b ? extra.runsOut : 0) })
  const outlasts = Math.min(lasting, extra.limit - extra.amount)
  if (w.resetsAt && outlasts > 0) w.outlasts = outlasts
  return w
}

`,
  );
  source = replacePinned(
    source,
    "totalOf(credits, extra)",
    'totalOf(credits, extra, outlastsOf(sum, packages, Date.parse(credits.resetsAt ?? ""), (code) => !ofPlan(code), site))',
  );
  source = replacePinned(
    source,
    "totalOf(credits, w)",
    'totalOf(credits, w, outlastsOf(sum, packages, Date.parse(credits.resetsAt ?? ""), (code) => !ofPlan(code), site))',
  );
  return source;
}
