import { createHash } from "node:crypto";

export const ARCHIVED_TOOL_RESULT_PREFIX = "[Archived tool result]";

export interface ArchivedToolResultIdentity {
  toolCallId: string;
  contentHash: string;
}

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
  // 取回说明已由 ReadSessionContext 提供，逐条复制会随每个后续请求反复计入。
  const reference = JSON.stringify({
    sessionId: input.sessionId,
    toolResults: [
      { toolCallId: input.toolCallId, contentHash: toolResultContentHash(input.content) },
    ],
  });
  return `${ARCHIVED_TOOL_RESULT_PREFIX} Successful ${input.toolName}. ReadSessionContext ${reference}`;
}
