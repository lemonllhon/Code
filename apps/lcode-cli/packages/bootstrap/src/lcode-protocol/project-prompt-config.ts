import {
  lcodeProjectPromptConfigParamsSchema,
  lcodeProjectPromptConfigResultSchema,
  lcodeProtocolMethods,
  type LCodeProjectPromptConfigInput,
} from "@lcode/shared";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";

export function createProjectPromptConfigPort(
  host: Pick<LCodeProtocolAgentServerContext, "requestClient">,
  sessionId: string,
) {
  return (input: LCodeProjectPromptConfigInput, signal: AbortSignal, traceId: string) =>
    host.requestClient(
      lcodeProtocolMethods.projectPromptConfig,
      lcodeProjectPromptConfigParamsSchema.parse({ ...input, sessionId }),
      lcodeProjectPromptConfigResultSchema,
      { signal, trace: { traceId } },
    );
}
