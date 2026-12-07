import type { McpToolApprovalScope } from "@lcode/contracts";
import type { McpToolApproval } from "@lcode/shared";
import type {
  PermissionContext,
  PermissionToolCapability,
  ResolvedPermissionCapability,
} from "./service-types.js";

export interface ResolvedMcpPermissionPolicy {
  approval: McpToolApproval;
  scope: McpToolApprovalScope;
}

export interface McpPermissionOutcome {
  ruleId: string;
  reason: string;
}

export function resolveMcpPermissionPolicy(
  capability: ResolvedPermissionCapability,
  toolCapability?: PermissionToolCapability,
): ResolvedMcpPermissionPolicy | undefined {
  if (capability.permissionName !== "mcp") return undefined;
  const approval = toolCapability?.permission?.mcpApproval;
  if (!approval) return undefined;
  return {
    approval,
    scope: toolCapability?.permission?.mcpApprovalScope ?? "tool",
  };
}

export function resolveMcpDenyDecision(
  context: PermissionContext,
  mcp: ResolvedMcpPermissionPolicy | undefined,
): McpPermissionOutcome | undefined {
  if (mcp?.approval !== "deny") return undefined;
  return {
    ruleId: "rule.mcp.deny",
    reason: `MCP tool ${context.toolName} is explicitly denied`,
  };
}

/**
 * 原因：逐工具显式 ask 通过 alwaysAsk 压过放行分支，但计划模式下声明为破坏性的 MCP 工具
 * 仍应按计划模式阻断，不能因 alwaysAsk 提前返回 ask 而绕过计划模式只读约束。
 */
export function resolveAlwaysAskMcpPlanDeny(
  context: PermissionContext,
  capability: ResolvedPermissionCapability,
): McpPermissionOutcome | undefined {
  if (
    !(context.planEnabled ?? context.mode === "plan") ||
    capability.permissionName !== "mcp" ||
    !capability.destructive
  ) {
    return undefined;
  }
  return {
    ruleId: "mode.plan.nonReadOnly",
    reason: "Plan mode only allows read-only, non-destructive tools",
  };
}

/**
 * 原因：服务器默认审批（writes / prompt）属于常规模式下的默认策略，开启完全访问时应放行，
 * 同时保持排在全局禁用、项目 deny/ask 与计划模式之后，避免与同服务器 allow 规则优先级不一致。
 */
export function resolveMcpAllowDecision(
  context: PermissionContext,
  mcp: ResolvedMcpPermissionPolicy | undefined,
): McpPermissionOutcome | undefined {
  if (!mcp) return undefined;
  if (mcp.approval === "allow") {
    return {
      ruleId: "rule.mcp.allow",
      reason: `MCP tool ${context.toolName} is explicitly allowed`,
    };
  }
  if (context.mode === "yolo" && mcp.approval === "ask" && mcp.scope === "default") {
    return {
      ruleId: "mode.yolo",
      reason: "Yolo mode bypasses server default MCP prompts",
    };
  }
  return undefined;
}
