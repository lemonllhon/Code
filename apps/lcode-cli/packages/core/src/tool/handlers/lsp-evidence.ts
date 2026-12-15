import { createHmac, randomBytes } from "node:crypto";
import type { ToolExecutionContext } from "../types.js";

const secret = randomBytes(32);

export function evidenceKey(context: ToolExecutionContext, filePath: string) {
  return JSON.stringify([
    context.sessionId,
    context.workspaceIdentity?.trim() || context.workspaceRoot,
    context.workspaceRoot,
    context.remoteSessionId,
    context.lspMemberId,
    filePath,
  ]);
}

// 目标服务的摘要只描述编辑内容。再绑定当前 CLI 进程、会话和原始请求，阻止跨成员复用。
export function previewDigest(
  context: ToolExecutionContext,
  filePath: string,
  operation: string,
  line: number,
  character: number,
  query: string,
  digest: string,
) {
  return createHmac("sha256", secret)
    .update(
      JSON.stringify([evidenceKey(context, filePath), operation, line, character, query, digest]),
    )
    .digest("hex");
}
