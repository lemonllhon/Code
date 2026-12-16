import { createAgentStateId } from "./subagents-types.js";
import { z } from "zod";
import { modelSelectionSchema } from "../providers/model-selection.js";

const key = z.string().trim().min(1);
const roleRuleSchema = z.union([
  z.object({ mode: z.literal("fixed"), selection: modelSelectionSchema }).strict(),
  z.object({ mode: z.literal("parent"), reasoningLevel: key.optional() }).strict(),
]);
export type ModelPlanRoleRule = z.infer<typeof roleRuleSchema>;

type Selection = z.infer<typeof modelSelectionSchema>;
const planSchema = z
  .object({
    id: key,
    name: key.max(80),
    defaultModel: modelSelectionSchema.optional(),
    fallback: modelSelectionSchema.optional(),
    roleRules: z.record(key, roleRuleSchema).optional(),
    // 仅旧方案需要延迟读取其他工作区的 Markdown。已处理的角色清空规则后必须跟随方案。
    migratedProfileIds: z.array(key).optional(),
  })
  .strict()
  .refine((plan) => !plan.fallback || !!plan.defaultModel, "Fallback requires a default model");

const legacySchema = z
  .object({
    id: key,
    name: key.max(80),
    preference: z.enum(["economy", "balanced", "quality"]),
    fast: modelSelectionSchema,
    balanced: modelSelectionSchema,
    deep: modelSelectionSchema,
    fallback: modelSelectionSchema.optional(),
    roleRules: z
      .record(
        key,
        z.union([
          roleRuleSchema,
          z.object({ mode: z.enum(["smart", "fast", "balanced", "deep"]) }).strict(),
        ]),
      )
      .optional(),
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

// 旧方案只在读取时转换一次。按未传任务难度时的实际选择保留角色差异。
function migratePlan(
  plan: z.infer<typeof legacySchema>,
  inherit: ModelPlanState["inherit"],
  builtIns: Partial<Record<string, Selection>>,
  plugins: Record<string, Selection>,
): ModelPlan {
  const defaultModel =
    plan.preference === "quality"
      ? plan.deep
      : plan.preference === "economy"
        ? plan.fast
        : plan.balanced;
  const rules: Record<string, ModelPlanRoleRule> = {};
  const special: Record<string, Selection> = {
    explore: plan.preference === "quality" ? plan.balanced : plan.fast,
    architect: plan.deep,
    database: plan.deep,
    ui_designer: plan.deep,
    reviewer: plan.deep,
  };
  for (const [name, selection] of Object.entries(special)) {
    if (JSON.stringify(selection) !== JSON.stringify(defaultModel))
      rules[createAgentStateId({ name, scope: "built-in", source: "built-in" })] = {
        mode: "fixed",
        selection,
      };
  }
  const automatic = { ...rules };
  for (const [id, options] of Object.entries(inherit)) rules[id] = { mode: "parent", ...options };
  for (const [name, selection] of Object.entries(builtIns)) {
    if (selection)
      rules[createAgentStateId({ name, scope: "built-in", source: "built-in" })] = {
        mode: "fixed",
        selection,
      };
  }
  for (const [id, selection] of Object.entries(plugins)) rules[id] = { mode: "fixed", selection };
  for (const [id, rule] of Object.entries(plan.roleRules ?? {})) {
    if (rule.mode === "smart") {
      if (automatic[id]) rules[id] = automatic[id];
      else delete rules[id];
    } else if (rule.mode === "parent" || rule.mode === "fixed") rules[id] = rule;
    else rules[id] = { mode: "fixed", selection: plan[rule.mode] };
  }
  return {
    id: plan.id,
    name: plan.name,
    defaultModel,
    fallback: plan.fallback,
    roleRules: rules,
    migratedProfileIds: Object.keys(plan.roleRules ?? {}).filter((id) => id.startsWith("user:")),
  };
}

export function normalizeModelPlanState(
  raw: unknown,
  builtIns: Partial<Record<string, Selection>> = {},
  plugins: Record<string, Selection> = {},
): ModelPlanState {
  const parsed = stateSchema
    .extend({ plans: z.array(z.union([planSchema, legacySchema])) })
    .parse(raw === undefined ? { plans: [], projects: {}, inherit: {} } : raw);
  const state = {
    ...parsed,
    plans: parsed.plans.map((plan) =>
      "preference" in plan ? migratePlan(plan, parsed.inherit, builtIns, plugins) : plan,
    ),
  };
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

/** 设置预览与运行时共用优先级。团队资格由调用方先行判定。 */
export function resolvePlanRoleRule(
  policy: ModelPlanPolicy,
  id: string,
  selection?: Selection,
): ModelPlanRoleRule | { mode: "default"; selection: Selection } {
  const plan = policy.plan;
  const rule = plan?.roleRules?.[id];
  if (rule) return rule;
  if (
    selection &&
    (!plan ||
      (plan.migratedProfileIds && id.startsWith("user:") && !plan.migratedProfileIds.includes(id)))
  )
    return { mode: "fixed", selection };
  if (!plan) return { mode: "parent", ...policy.inherit[id] };
  return plan.defaultModel ? { mode: "default", selection: plan.defaultModel } : { mode: "parent" };
}

// 角色文件随项目加载。只转换本次可见的旧角色，保留其他项目尚未加载的选择。
export function prepareModelPlanDraft(
  plan: ModelPlan,
  agents: readonly { id: string; modelSelection?: Selection }[],
): ModelPlan {
  const draft = structuredClone(plan);
  if (!draft.migratedProfileIds) return draft;
  const migrated = new Set(draft.migratedProfileIds);
  for (const { id, modelSelection } of agents) {
    if (!id.startsWith("user:") || migrated.has(id)) continue;
    migrated.add(id);
    if (modelSelection) {
      draft.roleRules ??= {};
      draft.roleRules[id] ??= { mode: "fixed", selection: modelSelection };
    }
  }
  draft.migratedProfileIds = [...migrated];
  return draft;
}
