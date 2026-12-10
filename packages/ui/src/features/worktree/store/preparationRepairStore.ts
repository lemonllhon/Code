import { create } from "zustand";
import type { WorktreeExecutionBinding } from "@lcode/shared";

export type PreparationRepairExecutor = (binding: WorktreeExecutionBinding) => Promise<void>;
interface State {
  executors: Record<string, { token: string; run: PreparationRepairExecutor }>;
  register(key: string, run: PreparationRepairExecutor): () => void;
}
/** 只登记当前窗口的操作入口；决策和修复会话归属始终读取 Host journal。 */
export const usePreparationRepairStore = create<State>((set) => ({
  executors: {},
  register(key, run) {
    const token = crypto.randomUUID();
    set((state) => ({ executors: { ...state.executors, [key]: { token, run } } }));
    return () =>
      set((state) => {
        if (state.executors[key]?.token !== token) return state;
        const executors = { ...state.executors };
        delete executors[key];
        return { executors };
      });
  },
}));
