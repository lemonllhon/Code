import { BASH_BATCH_MAX_JOBS, BashBatchInputSchema } from "@lcode/contracts";
import { resolveToolWorkingDirectory } from "../path-policy.js";
import type {
  ToolPermissionRulePolicy,
  ToolRuntimePermissionCapability,
  ToolRuntimePermissionCapabilityContext,
} from "../types.js";
import { resolveBashPermissionRulePolicy } from "./bash-command-permission-policy.js";
import { isRuntimeReadOnlyBashCommand } from "./bash-semantics.js";
import { supportsPosixCommandAnalysis } from "./shell-command-analysis.js";

// 仅按父会话目录判断会把其他目录的 Git 上下文误判为只读。沿用执行端的两级 cwd 解析。
function withDirectory(context: ToolRuntimePermissionCapabilityContext | undefined, cwd?: string) {
  if (!cwd || !context?.workingDirectory) return context;
  const workspaceRoot = context.workspaceRoot ?? context.workingDirectory;
  const workingDirectory = resolveToolWorkingDirectory(cwd, {
    operation: "execute",
    workingDirectory: context.workingDirectory,
    workspaceRoot,
  });
  return { ...context, workingDirectory, workspaceRoot };
}

function extractBashBatchCommands(
  input: unknown,
  context?: ToolRuntimePermissionCapabilityContext,
) {
  const parsed = BashBatchInputSchema.safeParse(input);
  if (!parsed.success) return undefined;
  const base = withDirectory(context, parsed.data.cwd);
  const commands = [
    ...(parsed.data.cmds ?? []).map((command) => ({ command, context: base })),
    ...(parsed.data.jobs ?? []).map((job) => ({
      command: job.cmd,
      context: withDirectory(base, job.cwd),
    })),
  ];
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
  const commands = extractBashBatchCommands(input, context);
  if (!commands || commands.length === 0) return undefined;

  for (const { command, context: jobContext } of commands) {
    if (!isRuntimeReadOnlyBashCommand(command, jobContext)) {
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
  const commands = extractBashBatchCommands(input, context);
  if (!commands || commands.length === 0) return undefined;

  const subPolicies = commands
    .map(({ command, context: jobContext }) => ({
      command,
      readOnly:
        supportsPosixCommandAnalysis(jobContext?.bashShellSelection) &&
        isRuntimeReadOnlyBashCommand(command, jobContext),
      policy: resolveBashPermissionRulePolicy({ command }, jobContext),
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
