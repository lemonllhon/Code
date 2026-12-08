import type {
  CompletedToolPartMetadata,
  MessageId,
  MessagePart,
  Model,
  PartId,
  ToolCall,
  TraceContext,
} from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { requireRuntimeToolCallName } from "../helpers/index.js";

const EMPTY_TOOL_NAME_PLACEHOLDER = "empty_tool_name";
const PROVIDER_TOOL_NAME_METADATA_KEY = "providerToolName";

interface NonEmptyToolNameProjection {
  metadata?: Record<string, unknown>;
  toolName: string;
}

export interface PendingToolPartInput {
  assistantMessageId: MessageId;
  declarationIndex: number;
  input: Record<string, unknown>;
  partID: PartId;
  toolCall: ToolCall;
  traceContext: TraceContext;
  metadata?: CompletedToolPartMetadata;
  model: Model;
}

export function projectToolNameForNonEmptyBoundary(toolName: string): NonEmptyToolNameProjection {
  if (toolName.trim().length > 0) {
    return { toolName };
  }
  return {
    metadata: { [PROVIDER_TOOL_NAME_METADATA_KEY]: toolName },
    toolName: EMPTY_TOOL_NAME_PLACEHOLDER,
  };
}

export function buildPendingToolPart(
  runtime: AgentRuntimeInternal,
  options: PendingToolPartInput,
): MessagePart {
  const projected =
    typeof options.toolCall.name === "string" && options.toolCall.name.trim().length === 0
      ? projectToolNameForNonEmptyBoundary(options.toolCall.name)
      : {
          toolName: requireRuntimeToolCallName(options.toolCall, {
            logger: runtime.logger,
            model: options.model,
            source: "persistPendingToolPart",
            traceContext: options.traceContext,
          }),
        };
  return {
    id: options.partID,
    sessionID: runtime.sessionId,
    messageID: options.assistantMessageId,
    type: "tool",
    callID: options.toolCall.id,
    declarationIndex: options.declarationIndex,
    tool: projected.toolName,
    metadata: {
      ...projected.metadata,
      ...options.metadata,
    },
    state: {
      status: "pending",
      input: options.input,
      raw: JSON.stringify({
        tool: projected.toolName,
        input: options.toolCall.input,
      }),
    },
  };
}

export async function persistPendingToolPart(
  runtime: AgentRuntimeInternal,
  options: PendingToolPartInput,
): Promise<void> {
  await runtime.persistPart(buildPendingToolPart(runtime, options), options.traceContext);
}

/**
 * 根因：多工具并发响应在流结束后逐条 persistPendingToolPart 会触发 N 次 SQLite 自动提交。
 * 修复依据：复用既有 SessionStorePort.saveParts 在单事务内批量落盘多个 pending tool parts；
 * 单条调用或未注入 saveParts 的轻量测试夹具保持走既有 persistPart 路径。
 */
export async function persistPendingToolParts(
  runtime: AgentRuntimeInternal,
  options: {
    assistantMessageId: MessageId;
    items: readonly PendingToolPartInput[];
    traceContext: TraceContext;
  },
): Promise<void> {
  if (options.items.length === 0) return;
  const parts = options.items.map((item) => buildPendingToolPart(runtime, item));
  if (parts.length > 1 && runtime.sessionStore?.saveParts) {
    await runtime.sessionStore.saveParts({
      sessionID: runtime.sessionId,
      messageID: options.assistantMessageId,
      parts,
    });
    return;
  }
  for (const part of parts) {
    await runtime.persistPart(part, options.traceContext);
  }
}
