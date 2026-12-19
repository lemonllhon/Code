import { AgentType, CoreErrorType, createCoreError, type AgentInput } from "@lcode/contracts";
import type { ToolExecutionContext } from "../execution-context.js";

export function resolveAgentAssignment(parsed: AgentInput, context: ToolExecutionContext) {
  const task = context.orchestration?.claim(
    "agent",
    parsed.orchestrationTaskId,
    String(context.toolCallId),
  );
  if (
    (parsed.orchestrationTaskId && !task) ||
    (task &&
      (task.id !== parsed.orchestrationTaskId ||
        task.kind !== "agent" ||
        parsed.run_in_background ||
        context.subagentModelOverride ||
        (task.role && parsed.subagent_type && task.role !== parsed.subagent_type)))
  ) {
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      "Invalid orchestration assignment or agent role",
      { recoverable: true },
    );
  }
  const agentType = task?.role ?? parsed.subagent_type ?? AgentType.GeneralPurpose;
  const prompt = task
    ? [task.task, parsed.prompt === task.task ? "" : parsed.prompt].filter(Boolean).join("\n\n")
    : parsed.prompt;

  return {
    agentType,
    prompt,
    ...(task
      ? {
          orchestration: {
            id: task.id,
            role: task.role,
            selection: task.selection,
            fallback: task.fallback,
            retries: task.retries,
          },
        }
      : {}),
  };
}
