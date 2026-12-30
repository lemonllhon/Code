import { randomUUID } from "node:crypto";
import type {
  DesktopAssistantSelectedTarget,
  DesktopAssistantTargetScope,
} from "@lcode/shared/desktop-assistant";

export const DEFAULT_TARGET_PREVIEW_TTL_MS = 60_000;

export interface StoredTargetPreviewRecord {
  refId: string;
  bindingId: string;
  bindingGeneration: number;
  mode: "look" | "act";
  pid: number;
  windowId: number;
  appDisplayName: string;
  windowTitle: string;
  scope: DesktopAssistantTargetScope;
  scopeSummary: string;
  dataSentToModelSummary: string;
  protectedField: boolean;
  expiresAtMs: number;
}

export type TargetRefValidationResult =
  | { ok: true; record: StoredTargetPreviewRecord }
  | {
      ok: false;
      reasonCode:
        | "target_required"
        | "target_expired"
        | "target_binding_mismatch"
        | "protected_field"
        | "mode_mismatch";
    };

/**
 * 桌面助手服务端持有的不透明目标预览引用存储。
 *
 * Rust 小窗只能回传 `refId`，不能伪造窗口 PID/句柄、绕过过期校验或跨绑定代次复用旧目标。
 */
export function createDesktopAssistantTargetPreviewStore(options?: {
  ttlMs?: number;
  now?: () => number;
  maxEntries?: number;
}) {
  const ttlMs = options?.ttlMs ?? DEFAULT_TARGET_PREVIEW_TTL_MS;
  const now = options?.now ?? (() => Date.now());
  const maxEntries = options?.maxEntries ?? 32;
  const records = new Map<string, StoredTargetPreviewRecord>();

  function pruneExpired(): void {
    const currentMs = now();
    for (const [id, rec] of Array.from(records.entries())) {
      if (rec.expiresAtMs <= currentMs) records.delete(id);
    }
    while (records.size > maxEntries) {
      const oldestKey = records.keys().next().value;
      if (!oldestKey) break;
      records.delete(oldestKey);
    }
  }

  return {
    issue(input: {
      bindingId: string;
      bindingGeneration: number;
      mode: "look" | "act";
      pid: number;
      windowId: number;
      appDisplayName: string;
      windowTitle: string;
      scope: DesktopAssistantTargetScope;
      scopeSummary: string;
      dataSentToModelSummary: string;
      protectedField: boolean;
    }): DesktopAssistantSelectedTarget {
      pruneExpired();
      const refId = `tref-${randomUUID()}`;
      const expiresAtMs = now() + ttlMs;
      const record: StoredTargetPreviewRecord = {
        refId,
        bindingId: input.bindingId,
        bindingGeneration: input.bindingGeneration,
        mode: input.mode,
        pid: input.pid,
        windowId: input.windowId,
        appDisplayName: input.appDisplayName,
        windowTitle: input.windowTitle,
        scope: input.scope,
        scopeSummary: input.scopeSummary,
        dataSentToModelSummary: input.dataSentToModelSummary,
        protectedField: input.protectedField,
        expiresAtMs,
      };
      records.set(refId, record);
      return {
        refId: record.refId,
        pid: record.pid,
        windowId: record.windowId,
        appDisplayName: record.appDisplayName,
        windowTitle: record.windowTitle,
        scope: record.scope,
        scopeSummary: record.scopeSummary,
        dataSentToModelSummary: record.dataSentToModelSummary,
        protectedField: record.protectedField,
        expiresAtMs: record.expiresAtMs,
      };
    },

    validateAndConsume(params: {
      refId?: string;
      bindingId: string;
      bindingGeneration: number;
      mode: "look" | "act";
    }): TargetRefValidationResult {
      if (!params.refId) {
        return { ok: false, reasonCode: "target_required" };
      }
      const record = records.get(params.refId);
      if (!record) {
        return { ok: false, reasonCode: "target_expired" };
      }
      if (record.expiresAtMs <= now()) {
        records.delete(params.refId);
        return { ok: false, reasonCode: "target_expired" };
      }
      if (
        record.bindingId !== params.bindingId ||
        record.bindingGeneration !== params.bindingGeneration
      ) {
        return { ok: false, reasonCode: "target_binding_mismatch" };
      }
      if (record.mode !== params.mode) {
        return { ok: false, reasonCode: "mode_mismatch" };
      }
      if (record.protectedField) {
        records.delete(params.refId);
        return { ok: false, reasonCode: "protected_field" };
      }
      records.delete(params.refId);
      return { ok: true, record };
    },

    invalidateBinding(bindingId?: string): void {
      if (!bindingId) {
        records.clear();
        return;
      }
      for (const [id, rec] of Array.from(records.entries())) {
        if (rec.bindingId === bindingId) records.delete(id);
      }
    },

    size(): number {
      pruneExpired();
      return records.size;
    },
  };
}
