import {
  lcodeProtocolMethods,
  lcodeSessionSubagentsResultSchema,
  type LCodeSessionSubagentsResult,
} from "@lcode/shared";
import type { LCodeAgentListSessionSubagentsParams } from "./lcodeAgent.js";
import type { LCodeProtocolClient } from "./lcodeProtocolClient.js";

function isInvalidParamsProtocolError(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.name === "LCodeProtocolClientError" &&
    (error as { code?: unknown }).code === -32602
  );
}

/**
 * 调用 session/subagents；当 fileScopeOnly=true 时优先走 CLI 轻量谱系路径（可选单 RPC 带回
 * fileScopePaths，避免长会话触发上百次 rowsRange/fileChanges RPC 风暴）。
 * 若远端旧 CLI 因 .strict() 拒绝未知字段（-32602），按 includeFilePaths -> fileScopeOnly -> base
 * 逐级降级重发兼容载荷。
 */
export async function requestSessionSubagents(
  client: LCodeProtocolClient,
  params: LCodeAgentListSessionSubagentsParams,
): Promise<LCodeSessionSubagentsResult> {
  const basePayload = {
    sessionId: params.sessionId,
    ...(params.includeFileScope ? { includeFileScope: true } : {}),
    endedCursor: params.endedCursor,
    endedLimit: params.endedLimit ?? 20,
  };
  if (!params.fileScopeOnly) {
    return client.request(
      lcodeProtocolMethods.sessionSubagents,
      basePayload,
      lcodeSessionSubagentsResultSchema,
    );
  }
  const payloads: Array<Record<string, unknown>> = [
    ...(params.includeFilePaths
      ? [{ ...basePayload, fileScopeOnly: true, includeFilePaths: true }]
      : []),
    { ...basePayload, fileScopeOnly: true },
    basePayload,
  ];
  for (let index = 0; index < payloads.length; index += 1) {
    try {
      return await client.request(
        lcodeProtocolMethods.sessionSubagents,
        payloads[index]!,
        lcodeSessionSubagentsResultSchema,
      );
    } catch (error) {
      if (isInvalidParamsProtocolError(error) && index + 1 < payloads.length) continue;
      throw error;
    }
  }
  // 不可达：payloads 至少包含 basePayload，最后一次异常已上抛。
  throw new Error("Unexpected empty session/subagents request fallback chain");
}
