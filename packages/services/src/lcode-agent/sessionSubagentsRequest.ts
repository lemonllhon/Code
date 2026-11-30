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
 * 调用 session/subagents；当 fileScopeOnly=true 时优先走 CLI 轻量谱系路径，
 * 若远端旧 CLI 因 .strict() 拒绝未知字段（-32602）则自动降级重发兼容载荷。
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
  try {
    return await client.request(
      lcodeProtocolMethods.sessionSubagents,
      { ...basePayload, fileScopeOnly: true },
      lcodeSessionSubagentsResultSchema,
    );
  } catch (error) {
    if (isInvalidParamsProtocolError(error)) {
      return client.request(
        lcodeProtocolMethods.sessionSubagents,
        basePayload,
        lcodeSessionSubagentsResultSchema,
      );
    }
    throw error;
  }
}
