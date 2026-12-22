import type { ModelWaitWork } from "@lcode/shared/lcode-protocol-v4";
import type { MessageId, PartId, ToolCallId } from "../interfaces/shared.js";
import type { ModelNetworkStatusEvent } from "../model/index.js";

export type ModelStreamingKind =
  | "start"
  | "text_start"
  | "text_delta"
  | "text_end"
  | "reasoning_start"
  | "reasoning_delta"
  | "reasoning_end"
  | "tool_input_start"
  | "tool_input_delta"
  | "tool_input_end"
  | "tool_call"
  | "finish"
  | "error";

export interface ModelStreamingPayload {
  delta: string;
  done: boolean;
  kind?: ModelStreamingKind;
  assistantMessageId?: MessageId;
  partId?: PartId;
  toolCallId?: ToolCallId;
  toolName?: string;
  input?: unknown;
  providerExecuted?: boolean;
}

export type ModelNetworkStatusPayload = ModelNetworkStatusEvent;

/** 只读等待任务的本轮摘要，不进入消息和供应商请求。 */
export interface ModelWaitPreparedPayload {
  requestId: string;
  work: ModelWaitWork;
}
