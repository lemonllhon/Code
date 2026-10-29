import { createHash } from "node:crypto";

export const ARCHIVED_TOOL_RESULT_PREFIX = "[Archived tool result]";

export function toolResultContentHash(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

/** References existing persisted originals; no second copy, path alias or model call is created. */
export function archivedToolResultReference(input: {
  sessionId: string;
  toolCallId: string;
  toolName: string;
  content: string;
}): string {
  return `${ARCHIVED_TOOL_RESULT_PREFIX} Successful ${input.toolName} output (${input.content.length} characters). Original remains in session history. Retrieve exact details in one bounded ReadSessionContext call when needed: ${JSON.stringify(
    {
      sessionId: input.sessionId,
      query: "Retrieve the archived tool output needed for the current task",
      toolResults: [
        { toolCallId: input.toolCallId, contentHash: toolResultContentHash(input.content) },
      ],
    },
  )}. Historical output does not prove the current file version; Read current relevant ranges before editing externally changed files.`;
}
