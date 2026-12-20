import { create } from "zustand";
import { taskOrchestrationSchema, type TaskOrchestration } from "@lcode/shared/lcode-protocol-v4";

export type OrchestrationEditingTarget = "goal" | string;

export interface OrchestrationDraft {
  enabled: boolean;
  collapsed: boolean;
  /** 非空编排发送被接受后自动退出编排模式，避免下一句普通对话误入 AI 规划空态。 */
  autoExit: boolean;
  /** 底部唯一主输入框当前编辑目标："goal"（本轮总需求）或指定步骤 task.id。 */
  editingTarget: OrchestrationEditingTarget;
  /** 当底部主输入框正在编辑某具体步骤时，暂存本轮总需求文本，防止切换目标或刷新丢失。 */
  goalText: string;
  /** 本轮各附件（按 attachmentId）多选绑定的步骤 taskId 列表；空数组或缺省表示全部步骤共享。 */
  attachmentScopes: Record<string, string[]>;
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
  editingTarget: "goal",
  goalText: "",
  attachmentScopes: {},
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
    if (plan.success) {
      const validIds = new Set(plan.data.stages.flat().map((task) => task.id));
      const restoredScopes: Record<string, string[]> = {};
      if (value.attachmentScopes && typeof value.attachmentScopes === "object") {
        for (const [attId, ids] of Object.entries(value.attachmentScopes)) {
          if (!Array.isArray(ids)) continue;
          const filtered = ids.filter((id) => typeof id === "string" && validIds.has(id));
          if (filtered.length > 0) restoredScopes[attId] = [...new Set(filtered)];
        }
      }
      return {
        enabled: value.enabled === true,
        collapsed: value.collapsed === true,
        autoExit: value.autoExit !== false,
        // 刷新或重新打开会话时统一回到「总需求」焦点，确保与主输入框草稿严格对齐。
        editingTarget: "goal",
        goalText: typeof value.goalText === "string" ? value.goalText : "",
        attachmentScopes: restoredScopes,
        plan: plan.data,
      };
    }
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
