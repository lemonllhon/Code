import { AgentErrorCode, CoreErrorType, createCoreError, isCoreError } from "@lcode/contracts";
import {
  ErrorPayloadRole,
  projectExecutionErrorPayload,
  selectExecutionErrorMessage,
  withErrorPayloadRole,
} from "../errors/error-payload.js";
import { executionFailureLogFields } from "../errors/execution-failure-log.js";

export function subagentFailure(error: unknown) {
  return {
    errorMessage: selectExecutionErrorMessage(error, String(error)),
    failure: executionFailureLogFields(projectExecutionErrorPayload(error)),
  };
}

export function foregroundAgentError(
  error: unknown,
  context: { agentId: string; agentType: string; parentToolCallId: string },
) {
  if (isCoreError(error)) return error;
  return createCoreError(CoreErrorType.ToolExecutionFailed, "Explore subagent failed", {
    cause: error instanceof Error ? error : undefined,
    context: withErrorPayloadRole(
      { code: AgentErrorCode.CHILD_RUNTIME_FAILED, ...context },
      ErrorPayloadRole.Wrapper,
    ),
    recoverable: true,
  });
}
