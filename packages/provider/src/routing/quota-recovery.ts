import { z } from "zod";
import type { RoutingWindow } from "@lcode/shared/provider-routing";

const PREFIX = "quota-v1:";
// 插件 Worker 只引用其他 provider 工具，打包时应能完整移除这份仅供调度器使用的校验器。
const snapshotSchema = /* @__PURE__ */ createSnapshotSchema();
function createSnapshotSchema() {
  return z.strictObject({
    at: z.number().finite(),
    extra: z.string().optional(),
    windows: z
      .array(
        z.strictObject({
          id: z.string().min(1),
          unit: z.string().optional(),
          revision: z.number().int().nonnegative(),
          resetAt: z.number().finite().optional(),
          spent: z.boolean(),
          unused: z.boolean().optional(),
          limit: z.number().positive().optional(),
        }),
      )
      .max(100),
  });
}
type Snapshot = z.infer<typeof snapshotSchema>;

function parse(hint: string): Snapshot | undefined {
  if (!hint.startsWith(PREFIX) || hint.length > 8192) return;
  try {
    return snapshotSchema.safeParse(JSON.parse(hint.slice(PREFIX.length))).data;
  } catch {
    // 旧版或损坏的恢复记录不能授予提前放行权限。
    return;
  }
}

function encode(snapshot: Snapshot): string | undefined {
  if (snapshot.windows.length > 100) return;
  const hint = PREFIX + JSON.stringify(snapshot);
  return hint.length <= 8192 ? hint : undefined;
}

// 同一批并发失败只差拒绝时间时保留最近基线。跨故障、周期或供应商私有证明不能互相覆盖。
export function mergeQuotaHints(a?: string, b?: string): string | undefined {
  if (!a || !b) return;
  const first = parse(a),
    second = parse(b);
  if (
    !first ||
    !second ||
    first.extra !== second.extra ||
    JSON.stringify(first.windows) !== JSON.stringify(second.windows)
  )
    return;
  return first.at > second.at ? a : b;
}

function unused(w: RoutingWindow): boolean | undefined {
  const byRemaining =
    w.limit !== undefined && w.limit > 0 && w.remaining !== undefined
      ? w.remaining === w.limit
      : undefined;
  const byPercent = w.usedPercent !== undefined ? w.usedPercent === 0 : undefined;
  if (byRemaining !== undefined && byPercent !== undefined && byRemaining !== byPercent) return;
  return byRemaining ?? byPercent;
}

function readings(windows: readonly RoutingWindow[], now: number) {
  const seen = new Set<string>();
  const result: Snapshot["windows"] = [];
  for (const w of windows) {
    if (w.kind === "informational") continue;
    if (
      w.quality !== "fresh" ||
      w.stableId === false ||
      w.kind === "unknown" ||
      (w.expiresAt !== undefined && !(w.expiresAt > now)) ||
      (w.resetAt !== undefined && !(w.resetAt > now)) ||
      (w.remaining === undefined && w.usedPercent === undefined) ||
      (w.remaining !== undefined && (!Number.isFinite(w.remaining) || w.remaining < 0)) ||
      (w.usedPercent !== undefined && (!Number.isFinite(w.usedPercent) || w.usedPercent < 0)) ||
      !Number.isSafeInteger(w.revision) ||
      w.revision < 0 ||
      seen.has(w.resourceId)
    )
      return;
    seen.add(w.resourceId);
    result.push({
      id: w.resourceId,
      unit: w.unit,
      revision: w.revision,
      resetAt: w.resetAt,
      spent: w.remaining === 0 || (w.usedPercent ?? 0) >= 100,
      unused: unused(w),
      limit: w.limit !== undefined && Number.isFinite(w.limit) && w.limit > 0 ? w.limit : undefined,
    });
  }
  return result;
}

/** 只记录同一受限资源的窗口和版本，原额度账本仍负责判定消费和可用量。 */
export function quotaRecoveryHint(
  windows: readonly RoutingWindow[],
  now: number,
  extra?: string,
): string | undefined {
  // 缺少采样时可以等待新的完整周期。无效采样中可能已有耗尽项，不能降级为空基线。
  const snapshot = readings(windows, now);
  return snapshot && encode({ at: now, windows: snapshot, extra });
}

export function readQuotaRecoveryExtra(hint: string): string | undefined {
  return parse(hint)?.extra;
}

/** true 表示恢复，字符串为更新后的额度基线，缺少证据时保持原状态。 */
export function compareQuotaRecovery(
  hint: string,
  windows: readonly RoutingWindow[],
  now: number,
  readStartedAt?: number,
): true | string | undefined {
  const baseline = parse(hint);
  if (!baseline || (readStartedAt !== undefined && !(readStartedAt > baseline.at))) return;
  const current = readings(windows, now);
  if (!current?.length) return;
  const byId = new Map(current.map((w) => [w.id, w]));
  let wasSpent = false;
  let refilled = false;
  let allFull = true;
  let changed = current.length !== baseline.windows.length;
  for (const old of baseline.windows) {
    const value = byId.get(old.id);
    // 同一旧周期的迟到读数或省略了已耗尽窗口的局部刷新都不能证明恢复。
    if (
      !value ||
      value.unit !== old.unit ||
      value.revision < old.revision ||
      (value.revision === old.revision &&
        (value.spent !== old.spent || value.unused !== old.unused)) ||
      (old.resetAt !== undefined && (value.resetAt ?? -Infinity) < old.resetAt)
    )
      return;
    wasSpent ||= old.spent;
    changed ||= value.revision > old.revision;
    // 两次查询之间可能已经用尽又回满，单纯顺延截止时间或局部余额波动不构成重置。
    allFull &&= value.unused === true && value.limit === old.limit;
    refilled ||= old.unused === false && value.unused === true && value.revision > old.revision;
  }
  if (!changed) return;
  if (
    !current.some((w) => w.spent) &&
    (wasSpent || (refilled && allFull && current.every((w) => w.unused)))
  )
    return true;
  // 拒绝时可能只有旧缓存。保存后续读数和读取起点，避免先发后到的响应覆盖较新的耗尽状态。
  return encode({ ...baseline, at: readStartedAt ?? now, windows: current });
}
