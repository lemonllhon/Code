import { z } from "zod";
import { modelSelectionSchema } from "../providers/model-selection.js";

const key = z.string().trim().min(1);
const roleRuleSchema = z.union([
  z.object({ mode: z.enum(["smart", "fast", "balanced", "deep"]) }).strict(),
  z.object({ mode: z.literal("fixed"), selection: modelSelectionSchema }).strict(),
  z.object({ mode: z.literal("parent"), reasoningLevel: key.optional() }).strict(),
]);
export type ModelPlanRoleRule = z.infer<typeof roleRuleSchema>;

const planSchema = z
  .object({
    id: key,
    name: key.max(80),
    preference: z.enum(["economy", "balanced", "quality"]),
    fast: modelSelectionSchema,
    balanced: modelSelectionSchema,
    deep: modelSelectionSchema,
    fallback: modelSelectionSchema.optional(),
    roleRules: z.record(key, roleRuleSchema).optional(),
  })
  .strict();
const stateSchema = z
  .object({
    plans: z.array(planSchema),
    defaultId: key.optional(),
    projects: z.record(z.string(), key),
    inherit: z.record(z.string(), z.object({ reasoningLevel: key.optional() }).strict()),
  })
  .strict();
export type ModelPlan = z.infer<typeof planSchema>;
export type ModelPlanState = z.infer<typeof stateSchema>;
export type ModelPlanPolicy = { plan?: ModelPlan; inherit: ModelPlanState["inherit"] };
export type ModelPlanMutation =
  | { type: "save"; plan: Omit<ModelPlan, "id"> & { id?: string } }
  | { type: "delete"; id: string }
  | { type: "default"; id?: string }
  | { type: "project"; workspacePath: string; workspaceIdentity?: string; id?: string }
  | { type: "inherit"; agentId: string; enabled: boolean; reasoningLevel?: string };

export function normalizeModelPlanState(raw: unknown): ModelPlanState {
  const state = stateSchema.parse(
    raw === undefined ? { plans: [], projects: {}, inherit: {} } : raw,
  );
  const ids = new Set(state.plans.map((plan) => plan.id));
  const names = new Set(state.plans.map((plan) => plan.name.toLowerCase()));
  if (ids.size !== state.plans.length || names.size !== ids.size)
    throw new Error("Duplicate model plan");
  for (const id of [state.defaultId, ...Object.values(state.projects)]) {
    if (id !== undefined && !ids.has(id)) throw new Error("Missing or referenced model plan");
  }
  return state;
}
export function resolveModelPlanPolicy(state: ModelPlanState, workspace: string): ModelPlanPolicy {
  const id = Object.hasOwn(state.projects, workspace) ? state.projects[workspace] : state.defaultId;
  return { plan: state.plans.find((plan) => plan.id === id), inherit: state.inherit };
}

export function selectPlanTier(
  preference: ModelPlan["preference"],
  name: string,
  complexity?: "low" | "medium" | "high",
) {
  const role = name.toLowerCase();
  const careful = ["architect", "database", "ui_designer", "reviewer"].includes(role);
  const level = complexity ?? (careful ? "high" : role === "explore" ? "low" : "medium");
  if (level === "high" || (level === "medium" && preference === "quality")) return "deep";
  if (careful || preference === "quality" || (level === "medium" && preference === "balanced"))
    return "balanced";
  return "fast";
}

/** 设置预览与运行时共用优先级。团队资格由调用方先行判定。 */
export function resolvePlanRoleRule(
  policy: ModelPlanPolicy,
  id: string,
  selection?: ModelPlan["fast"],
): ModelPlanRoleRule {
  const rule = policy.plan?.roleRules?.[id];
  if (rule) return rule;
  if (selection) return { mode: "fixed", selection };
  const inherit = policy.inherit[id];
  if (inherit || !policy.plan) return { mode: "parent", ...inherit };
  return { mode: "smart" };
}
