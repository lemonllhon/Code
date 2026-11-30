export type EditReadRecoveryReason =
  | "missing_read"
  | "partial_read"
  | "stale_read"
  | "old_string_not_found"
  | "ambiguous_old_string";

export interface PersistedReadFileStateInvalidation {
  schemaVersion: 1;
  path: string;
  workspaceKey: string;
  reason: EditReadRecoveryReason;
  invalidatedEntries: number;
}

const REASONS: ReadonlySet<string> = new Set<EditReadRecoveryReason>([
  "missing_read",
  "partial_read",
  "stale_read",
  "old_string_not_found",
  "ambiguous_old_string",
]);

/** 仅未读、截断读或外部变更才作废已读授权；版本未变的匹配失败仅强制下次 Read 返回正文。 */
export function shouldEvictReadAuthorization(reason: EditReadRecoveryReason): boolean {
  return reason === "missing_read" || reason === "partial_read" || reason === "stale_read";
}

export function parseReadFileStateInvalidation(
  metadata: unknown,
): PersistedReadFileStateInvalidation | undefined {
  if (!metadata || typeof metadata !== "object") return undefined;
  const value = (metadata as Record<string, unknown>).readFileStateInvalidation;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (
    record.schemaVersion !== 1 ||
    typeof record.path !== "string" ||
    !record.path.trim() ||
    typeof record.workspaceKey !== "string" ||
    !record.workspaceKey.trim() ||
    typeof record.reason !== "string" ||
    !REASONS.has(record.reason) ||
    typeof record.invalidatedEntries !== "number" ||
    !Number.isSafeInteger(record.invalidatedEntries) ||
    record.invalidatedEntries < 0
  )
    return undefined;
  return {
    schemaVersion: 1,
    path: record.path,
    workspaceKey: record.workspaceKey,
    reason: record.reason as EditReadRecoveryReason,
    invalidatedEntries: record.invalidatedEntries,
  };
}
