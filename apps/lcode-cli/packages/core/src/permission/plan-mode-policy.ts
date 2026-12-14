import {
  ENTER_PLAN_MODE_TOOL_NAME,
  EXIT_PLAN_MODE_TOOL_NAME,
  type CollaborationMode,
} from "@lcode/contracts";

import type { ResolvedPermissionCapability } from "./service-types.js";

interface PlanModeTransitionContext {
  toolName: string;
  mode: CollaborationMode;
  planEnabled?: boolean;
  prePlanMode?: Exclude<CollaborationMode, "plan">;
}

interface PlanModeTransitionPermission {
  behavior: "allow" | "deny";
  reason: string;
  ruleId: string;
}

export function resolvePlanModePermission(
  capability: ResolvedPermissionCapability,
  strictPlanReadOnly: boolean,
): PlanModeTransitionPermission {
  if (capability.readOnly && !capability.destructive) {
    return {
      behavior: "allow",
      ruleId: "mode.plan.readOnly",
      reason: "Plan mode allows read-only tool execution",
    };
  }
  if (!strictPlanReadOnly && capability.permissionName === "mcp" && !capability.destructive) {
    return {
      behavior: "allow",
      ruleId: "mode.plan.mcp",
      reason: "Plan mode allows non-destructive MCP tool execution",
    };
  }
  if (
    capability.allowedInPlanMode &&
    capability.sideEffectScope === "session" &&
    !capability.destructive &&
    !capability.needsApproval
  ) {
    return {
      behavior: "allow",
      ruleId: "mode.plan.explicitSessionCapability",
      reason: "Plan mode allows this explicit non-destructive session control action",
    };
  }
  return {
    behavior: "deny",
    ruleId: "mode.plan.nonReadOnly",
    reason: "Plan mode only allows read-only, non-destructive tools",
  };
}

export function resolvePlanModeTransitionPermission(
  context: PlanModeTransitionContext,
): PlanModeTransitionPermission | undefined {
  if (context.toolName === ENTER_PLAN_MODE_TOOL_NAME) {
    return {
      behavior: "allow",
      reason: "EnterPlanMode switches to plan mode without a permission prompt",
      ruleId: "tool.plan.enter",
    };
  }

  if (
    context.toolName === EXIT_PLAN_MODE_TOOL_NAME &&
    !(context.planEnabled ?? context.mode === "plan")
  ) {
    return {
      behavior: "deny",
      reason: "ExitPlanMode can only be used while plan mode is active",
      ruleId: "mode.plan.exitOnly",
    };
  }

  return undefined;
}
