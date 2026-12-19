import { create } from "zustand";
import { taskOrchestrationSchema, type TaskOrchestration } from "@lcode/shared/lcode-protocol-v4";

export interface OrchestrationDraft {
  enabled: boolean;
  collapsed: boolean;
  /** 非空编排发送被接受后自动退出编排模式，避免下一句普通对话误入 AI 规划空态。 */
  autoExit: boolean;
  plan: TaskOrchestration;
}

interface DraftState {
  byKey: Record<string, OrchestrationDraft>;
}

export const useOrchestrationDraftStore = create<DraftState>(() => ({ byKey: {} }));
export const initialDraft: OrchestrationDraft = {
  enabled: false,
  collapsed: false,
  autoExit: true,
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
    const rawPlan = value?.plan;
    const sanitizedPlan =
      rawPlan && Array.isArray(rawPlan.stages)
        ? {
            ...rawPlan,
            stages: rawPlan.stages
              .map((stage) =>
                Array.isArray(stage)
                  ? stage.filter((task) => typeof task?.task === "string" && task.task.trim())
                  : [],
              )
              .filter((stage) => stage.length > 0),
          }
        : rawPlan;
    const plan = taskOrchestrationSchema.safeParse(sanitizedPlan);
    if (plan.success)
      return {
        enabled: value.enabled === true,
        collapsed: value.collapsed === true,
        autoExit: value.autoExit !== false,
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
