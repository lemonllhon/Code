import { randomUUID } from "node:crypto";
import {
  normalizeModelPlanState,
  type ModelPlanMutation,
  type ModelPlanState,
} from "@lcode/shared";

export function updateModelPlanState(
  current: ModelPlanState,
  params: ModelPlanMutation,
): ModelPlanState {
  const state = structuredClone(current);
  switch (params.type) {
    case "save": {
      const { id, ...draft } = params.plan;
      if (id === undefined) {
        const newId = randomUUID();
        state.plans.push({ ...draft, id: newId, revision: 1 });
        if (params.bind) {
          const key = params.bind.workspaceIdentity?.trim() || params.bind.workspacePath;
          if (!key.trim() || state.projects[key] !== params.bind.expectedId)
            throw new Error("Model plan conflict");
          state.projects = { ...state.projects, [key]: newId };
        }
      } else {
        const index = state.plans.findIndex((plan) => plan.id === id);
        if (index < 0) throw new Error("Missing model plan");
        // 文件锁只能串行写入，旧窗口仍可能用旧草稿覆盖整份新方案。
        const version = state.plans[index]!.revision ?? 0;
        if ((draft.revision ?? 0) !== version) throw new Error("Model plan conflict");
        state.plans[index] = { ...draft, id, revision: version + 1 };
      }
      break;
    }
    case "delete":
      state.plans = state.plans.filter((plan) => plan.id !== params.id);
      break;
    case "project": {
      const workspace = params.workspaceIdentity?.trim() || params.workspacePath;
      if (!workspace.trim()) throw new Error("Missing project");
      if (
        params.expectedId !== undefined &&
        (state.projects[workspace] ?? null) !== params.expectedId
      )
        throw new Error("Model plan conflict");
      if (params.id === undefined) delete state.projects[workspace];
      else state.projects = { ...state.projects, [workspace]: params.id };
      break;
    }
    case "inherit":
      if (!params.agentId.trim()) throw new Error("Missing role");
      if (params.enabled)
        state.inherit = {
          ...state.inherit,
          [params.agentId]: { reasoningLevel: params.reasoningLevel },
        };
      else delete state.inherit[params.agentId];
      break;
    default:
      throw new Error("Unknown plan operation");
  }
  return normalizeModelPlanState(state);
}
