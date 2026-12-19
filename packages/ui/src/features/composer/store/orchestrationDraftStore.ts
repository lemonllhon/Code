import { create } from "zustand";
import { taskOrchestrationSchema, type TaskOrchestration } from "@lcode/shared/lcode-protocol-v4";

export interface OrchestrationDraft {
  enabled: boolean;
  collapsed: boolean;
  plan: TaskOrchestration;
}

interface DraftState {
  byKey: Record<string, OrchestrationDraft>;
}

export const useOrchestrationDraftStore = create<DraftState>(() => ({ byKey: {} }));
export const initialDraft: OrchestrationDraft = {
  enabled: false,
  collapsed: false,
  plan: { mode: "auto", stages: [] },
};

// 只保存尚未发送的用户选择。窗口内的刷新可恢复草稿，不把任务明细同步到其他窗口。
const storageKey = (key: string) => "lcode:orchestration:v1:" + key;
export function restoreDraft(key: string): OrchestrationDraft {
  if (typeof window === "undefined") return initialDraft;
  try {
    const raw = window.sessionStorage.getItem(storageKey(key));
    if (!raw) return initialDraft;
    const value = JSON.parse(raw) as Partial<OrchestrationDraft>;
    const plan = taskOrchestrationSchema.safeParse(value?.plan);
    if (plan.success)
      return {
        enabled: value.enabled === true,
        collapsed: value.collapsed === true,
        plan: plan.data,
      };
  } catch {
    // 隐私模式下仍支持窗口内切换会话。
    return initialDraft;
  }
  return initialDraft;
}

export function persistDraft(key: string, draft?: OrchestrationDraft) {
  if (typeof window === "undefined") return;
  try {
    if (draft) window.sessionStorage.setItem(storageKey(key), JSON.stringify(draft));
    else window.sessionStorage.removeItem(storageKey(key));
  } catch {
    // 存储不可用时以内存为准，避免覆盖本窗口较新的选择。
    return;
  }
}
