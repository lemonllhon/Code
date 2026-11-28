// ============================================================
// Plan Mode Tool Provider Prompts
// ============================================================

export function createEnterPlanModeProviderDescription(
  options: {
    embeddedSearchEnabled?: boolean;
  } = {},
): string {
  const explorationTools = options.embeddedSearchEnabled
    ? "`find`/Glob, `grep`/Grep, and Read"
    : "Glob, Grep, and Read";

  // 进入计划模式仅切换读取权限；重复提示入场审批会让模型额外向用户确认。
  return `Enter read-only planning when implementation needs agreement on scope, architecture, or trade-offs. Explore with ${explorationTools}. Use AskUserQuestion for unresolved requirements. Submit the complete plan with ExitPlanMode for approval before implementation. Pure investigation and clearly authorized changes can proceed in the current mode.`;
}

export const ENTER_PLAN_MODE_PROVIDER_DESCRIPTION = createEnterPlanModeProviderDescription();

export const EXIT_PLAN_MODE_MODEL_INSTRUCTIONS = [
  "In plan mode, submit the complete implementation plan in the required plan field to request user approval. Resolve open requirements with AskUserQuestion first. ExitPlanMode handles approval and resumes implementation after acceptance.",
] as const;
