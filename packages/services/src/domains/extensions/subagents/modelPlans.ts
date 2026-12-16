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
      if (id === undefined) state.plans.push({ ...draft, id: randomUUID() });
      else {
        const index = state.plans.findIndex((plan) => plan.id === id);
        if (index < 0) throw new Error("Missing model plan");
        state.plans[index] = { ...draft, id };
      }
      break;
    }
    case "delete":
      state.plans = state.plans.filter((plan) => plan.id !== params.id);
      break;
    case "default":
      state.defaultId = params.id;
      break;
    case "project": {
      const workspace = params.workspaceIdentity?.trim() || params.workspacePath;
      if (!workspace.trim()) throw new Error("Missing project");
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
