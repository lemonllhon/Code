import {
  resolvePlanRoleRule,
  createAgentStateId,
  selectPlanTier,
  type ModelPlanPolicy,
} from "@lcode/shared";
import type { AgentProfile } from "../../subagent/profile.js";
import { createCoreError, CoreErrorType, type ModelSelection } from "../deps.js";
import { cloneModelSelection } from "../model-selection.js";
import type { EffectiveModelSelectionResult } from "@lcode/shared/model-selection";

const SUBAGENT_SELECTION_MESSAGES = {
  "selection-missing": "No model selected / 未选择模型",
  "account-connection-unavailable": "Account connection unavailable / 当前账号连接不可用",
  "provider-not-found": "Provider unavailable / 供应商不存在或不可用",
  "model-not-found": "Model unavailable / 模型不存在或不可用",
  "reasoning-level-missing": "No reasoning level selected / 未选择思考档位",
  "reasoning-level-not-supported": "Reasoning level unsupported / 不支持所选思考档位",
  "speed-missing": "No model speed selected / 未选择模型速度",
  "speed-not-supported": "Model speed unsupported / 不支持所选模型速度",
} satisfies Record<NonNullable<EffectiveModelSelectionResult["selectionIssue"]>, string>;

/** 显式 profile 是待解析意图；继承与内部 override 已有执行归属，不重新对应账号。 */
export function resolveSubagentSelection(input: {
  profileSelection?: ModelSelection | null;
  parentSelection?: ModelSelection | null;
  overrideSelection?: ModelSelection;
  resolveSelection?: (
    selection: ModelSelection,
    parent?: ModelSelection,
  ) => EffectiveModelSelectionResult;
}): { hasConcreteModel: boolean; selection: ModelSelection } {
  const explicit = input.profileSelection;
  // 父选择来自当前执行，不读全局偏好；缺少速度的模板才能按目标能力继承。
  const result: EffectiveModelSelectionResult = input.overrideSelection
    ? { effectiveSelection: input.overrideSelection }
    : explicit
      ? input.resolveSelection
        ? input.resolveSelection(
            cloneModelSelection(explicit),
            input.parentSelection ? cloneModelSelection(input.parentSelection) : undefined,
          )
        : { effectiveSelection: explicit }
      : { effectiveSelection: input.parentSelection ?? null };
  if (!result.effectiveSelection || result.selectionIssue) {
    const reason = result.selectionIssue ?? "selection-missing";
    const requested = input.overrideSelection ?? explicit ?? input.parentSelection;
    const identity = requested ? `; selection=${requested.providerId}/${requested.modelId}` : "";
    // 解析失败不能落回父模型，否则会悄悄改变用户显式指定的子任务模型。
    // 公共错误投影不读取结构化字段（只有 selectionIssue 时消费方看不到）；后台也只保留 message。
    // 因此同时给既有 reason 和消息补上原因，两个消费路径都能定位，不增加专用错误协议。
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      `Cannot start subagent: ${SUBAGENT_SELECTION_MESSAGES[reason]} [reason=${reason}${identity}]`,
      {
        recoverable: true,
        context: {
          selectionIssue: reason,
          reason,
          ...(result.effectiveSelection
            ? {
                providerId: result.effectiveSelection.providerId,
                modelId: result.effectiveSelection.modelId,
              }
            : {}),
        },
      },
    );
  }
  return {
    hasConcreteModel: explicit != null,
    selection: cloneModelSelection(result.effectiveSelection),
  };
}

export function resolvePlannedSelection(
  input: Omit<Parameters<typeof resolveSubagentSelection>[0], "profileSelection"> & {
    profile: AgentProfile;
    policy?: ModelPlanPolicy;
    complexity?: "low" | "medium" | "high";
    resumed?: ModelSelection;
  },
): { selection: ModelSelection; hasConcreteModel: boolean; fallback?: ModelSelection } {
  const { profile, policy, parentSelection } = input;
  if (input.overrideSelection || input.resumed || !policy)
    return resolveSubagentSelection({
      ...input,
      profileSelection: input.resumed ?? profile.modelSelection,
    });
  const id =
    profile.agentStateId ??
    createAgentStateId({
      name: profile.name,
      source: profile.source === "built-in" ? "built-in" : "user",
      scope: profile.source === "project" ? "workspace" : profile.source,
    });
  const plan = policy.plan;
  const rule = resolvePlanRoleRule(policy, id, profile.modelSelection);
  if (rule.mode === "fixed")
    return resolveSubagentSelection({ ...input, profileSelection: rule.selection });
  if (rule.mode === "parent") {
    const reasoningLevel = rule.reasoningLevel;
    const profileSelection =
      reasoningLevel && parentSelection
        ? { ...parentSelection, options: { ...parentSelection.options, reasoningLevel } }
        : undefined;
    return resolveSubagentSelection({ ...input, profileSelection });
  }
  if (!plan) return resolveSubagentSelection(input);
  const tier =
    rule.mode === "smart"
      ? selectPlanTier(plan.preference, profile.name, input.complexity)
      : rule.mode;
  const primary = plan[tier];
  const result = input.resolveSelection?.(
    cloneModelSelection(primary),
    parentSelection ?? undefined,
  );
  if (plan.fallback && result && (result.selectionIssue || !result.effectiveSelection)) {
    return resolveSubagentSelection({ ...input, profileSelection: plan.fallback });
  }
  const selection = resolveSubagentSelection({
    ...input,
    profileSelection: primary,
    resolveSelection: result ? () => result : undefined,
  });
  return { ...selection, fallback: plan.fallback };
}

export interface SubagentPlanFallback {
  selection: ModelSelection;
  onActivated: (selection: ModelSelection) => void;
}
