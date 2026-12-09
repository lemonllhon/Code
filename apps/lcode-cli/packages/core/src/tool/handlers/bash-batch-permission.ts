import { BASH_BATCH_MAX_JOBS, BashBatchInputSchema } from "@lcode/contracts";
import type {
  ToolPermissionRulePolicy,
  ToolRuntimePermissionCapability,
  ToolRuntimePermissionCapabilityContext,
} from "../types.js";
import { resolveBashPermissionRulePolicy } from "./bash-command-permission-policy.js";
import { isRuntimeReadOnlyBashCommand } from "./bash-semantics.js";
import { supportsPosixCommandAnalysis } from "./shell-command-analysis.js";

export function extractBashBatchCommands(input: unknown): string[] | undefined {
  const parsed = BashBatchInputSchema.safeParse(input);
  if (!parsed.success) return undefined;
  const commands: string[] = [];
  for (const cmd of parsed.data.cmds ?? []) {
    commands.push(cmd);
  }
  for (const job of parsed.data.jobs ?? []) {
    commands.push(job.cmd);
  }
  if (commands.length === 0 || commands.length > BASH_BATCH_MAX_JOBS) {
    return undefined;
  }
  return commands;
}

export function resolveBashBatchPermissionCapability(
  input: unknown,
  context?: ToolRuntimePermissionCapabilityContext,
): ToolRuntimePermissionCapability | undefined {
  if (!supportsPosixCommandAnalysis(context?.bashShellSelection)) return undefined;
  const commands = extractBashBatchCommands(input);
  if (!commands || commands.length === 0) return undefined;

  for (const cmd of commands) {
    if (!isRuntimeReadOnlyBashCommand(cmd, context)) {
      return undefined;
    }
  }

  return {
    concurrentSafe: true,
    destructive: false,
    needsApproval: false,
    readOnly: true,
    riskLevel: "low",
    sideEffectScope: "none",
    permission: {
      needsApproval: false,
      riskLevel: "low",
      sideEffectScope: "none",
    },
  };
}

export function resolveBashBatchPermissionRulePolicy(
  input: unknown,
  context?: ToolRuntimePermissionCapabilityContext,
): ToolPermissionRulePolicy | undefined {
  const commands = extractBashBatchCommands(input);
  if (!commands || commands.length === 0) return undefined;

  const subPolicies = commands
    .map((command) => ({
      command,
      readOnly:
        supportsPosixCommandAnalysis(context?.bashShellSelection) &&
        isRuntimeReadOnlyBashCommand(command, context),
      policy: resolveBashPermissionRulePolicy({ command }, context),
    }))
    .filter(
      (
        item,
      ): item is {
        command: string;
        readOnly: boolean;
        policy: ToolPermissionRulePolicy;
      } => item.policy !== undefined,
    );

  if (subPolicies.length !== commands.length) return undefined;

  return {
    suggestedPermissionUpdates: subPolicies.flatMap(
      (item) => item.policy.suggestedPermissionUpdates ?? [],
    ),
    evaluateRules(
      behavior: Parameters<ToolPermissionRulePolicy["evaluateRules"]>[0],
      rules: Parameters<ToolPermissionRulePolicy["evaluateRules"]>[1],
    ): boolean {
      if (behavior === "deny" || behavior === "ask") {
        return subPolicies.some((item) => item.policy.evaluateRules(behavior, rules));
      }
      const nonReadOnly = subPolicies.filter((item) => !item.readOnly);
      if (nonReadOnly.length === 0) return true;
      return nonReadOnly.every((item) => item.policy.evaluateRules("allow", rules));
    },
  };
}
