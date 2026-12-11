import type { SubagentRow } from "@lcode/shared/lcode-protocol-v4";
import { normalizeLCodeUiError } from "@/shared/lib/lcodeUiError.js";
import { normalizeWrappedErrorText } from "@/features/tool-calls/model/toolError.js";
import {
  resolveGenericProviderCodeAttribution,
  resolveStableTransportCodeAttribution,
} from "./chatErrorAttributionEvidence.js";

// 终态文案只从受控原因生成。旧记录的供应商响应可能包含请求标识，不能回显为标题或 tooltip。
function messageId(reason: string | undefined) {
  switch (reason) {
    case "network_error":
    case "stream_interrupted":
      return "chat.toolCall.agent.failure.connection";
    case "timeout":
    case "stream_idle_timeout":
      return "chat.toolCall.workflow.run.throttle.reason.timeout";
    case "server_error":
    case "provider_overloaded":
      return "chat.toolCall.workflow.run.throttle.reason.server";
    case "rate_limited":
      return "chat.toolCall.agent.failure.rateLimited";
    case "auth_failed":
      return "chat.toolCall.agent.failure.auth";
    default:
      return undefined;
  }
}

export function subagentTerminalMessageId(row: SubagentRow): string | undefined {
  if (row.status === "failed") return agentFailureMessageId(row.summaryText);
  if (row.status === "cancelled") return "chat.toolCall.status.stopped";
  return undefined;
}

export function agentFailureMessageId(...facts: unknown[]): string {
  for (const fact of facts) {
    if (!fact) continue;
    const stableLabel = typeof fact === "string" ? messageId(fact) : undefined;
    if (stableLabel) return stableLabel;
    const error = normalizeLCodeUiError(
      typeof fact === "string" ? normalizeWrappedErrorText(fact) : fact,
    );
    const code = error.attribution?.providerErrorCode ?? error.code;
    const label =
      messageId(error.attribution?.reason) ??
      messageId(code) ??
      messageId(
        resolveGenericProviderCodeAttribution(code)?.failureReason ??
          resolveStableTransportCodeAttribution(code)?.failureReason,
      );
    if (label) return label;
    // 旧前台 Agent 工具结果可能只保留 ProviderBusinessError.message。
    if (error.message === "Upstream HTTP/2 stream failed")
      return "chat.toolCall.agent.failure.connection";
  }
  return "chat.toolCall.status.failed";
}
