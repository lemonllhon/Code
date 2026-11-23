import { replacePinned } from "./vendor-source-patch.mjs";

/** 原 Host 需要明确的厂商分支事实；不能仅靠 aside 或窗口显示名推断奖励可用。 */
export function patchKiroBonus(source) {
  source = replacePinned(
    source,
    "const ON_BONUS = { aside: true, credits: true }",
    "const ON_BONUS = { aside: true, credits: true, __lcodeKiroBonusPool: true }",
  );
  source = replacePinned(
    source,
    "? { aside: true } : ON_BONUS",
    "? { aside: true, __lcodeKiroBonusPool: true } : ON_BONUS",
  );
  return replacePinned(
    source,
    'bonuses.push({ name: b?.displayName || "Bonus credits",',
    'bonuses.push({ __lcodeKiroBonusActive: String(b?.status ?? "").toUpperCase() === "ACTIVE", name: b?.displayName || "Bonus credits",',
  );
}
