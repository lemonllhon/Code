import { createHash } from "node:crypto";
import type { AuthDriverToolContinuationDiagnostic } from "../driver.js";

export interface ToolContinuationFact {
  sessionScope: string;
  model: string;
  toolIds: readonly string[];
}
export interface RequestToolContinuationFact extends ToolContinuationFact {
  hasTrailingNonToolResultBlock?: boolean;
}
export function diagnoseToolContinuationMismatch(
  channel: string,
  continuation: RequestToolContinuationFact,
  epochs: Iterable<{ closing?: Promise<void>; tools: ReadonlyMap<string, ToolContinuationFact> }>,
  matchCount: number,
  options?: { allowDetachedToolContinuation?: boolean },
): AuthDriverToolContinuationDiagnostic {
  const activeEpochs = [...epochs].filter((entry) => !entry.closing);
  const leasedEpochs = activeEpochs.filter((entry) => entry.tools.size > 0);
  const exactKey = JSON.stringify([continuation.sessionScope, continuation.model]);
  const reason: AuthDriverToolContinuationDiagnostic["reason"] =
    matchCount > 1
      ? "ambiguous-epoch"
      : activeEpochs.length === 0
        ? "no-epoch"
        : leasedEpochs.length === 0
          ? "lease-empty"
          : leasedEpochs.some((entry) => entry.tools.has(exactKey))
            ? "tool-id-mismatch"
            : leasedEpochs.some((entry) =>
                  [...entry.tools.values()].some(
                    (fact) => fact.sessionScope === continuation.sessionScope,
                  ),
                )
              ? "model-mismatch"
              : "lease-empty";
  return {
    channel,
    reason,
    epochCount: activeEpochs.length,
    leasedEpochCount: leasedEpochs.length,
    requestedToolCount: continuation.toolIds.length,
    allowDetachedToolContinuation: options?.allowDetachedToolContinuation === true,
    hasTrailingNonToolResultBlock: continuation.hasTrailingNonToolResultBlock === true,
  };
}
export function validToolContinuation(value: ToolContinuationFact): boolean {
  return (
    /^[a-f\d]{64}$/u.test(value.sessionScope) &&
    typeof value.model === "string" &&
    value.model.length > 0 &&
    value.model.length <= 1024 &&
    Array.isArray(value.toolIds) &&
    value.toolIds.length <= 4096 &&
    value.toolIds.every((id) => typeof id === "string" && id.length > 0 && id.length <= 512) &&
    new Set(value.toolIds).size === value.toolIds.length
  );
}

/** 只检查本次尾部工具交付；历史中相同 ID 或自由文本都不是续接凭据。 */
export function requestToolContinuation(
  body: Uint8Array | undefined,
  sessionKey?: string,
): RequestToolContinuationFact | undefined {
  if (!body || !sessionKey?.trim()) return;
  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return;
  }
  if (!payload || typeof payload.model !== "string") return;
  let ids: unknown[] = [];
  let hasTrailingNonToolResultBlock = false;
  if (Array.isArray(payload.messages)) {
    // 根因：Anthropic mid-conversation-system 会在末尾 tool_result 之后追加 role="system" 提醒消息，
    // 仅检查 messages.at(-1) 会漏掉实时工具续接（代理切换时无法回原代次、崩溃时逃逸 409 门禁）。
    // 修复依据：跳过末尾连续的 system 通知消息后再判定是否为 tool_result，与 agy-cli trailingMessages 对齐；
    // 独立的末尾非 tool_result user 消息仍返回 undefined，避免误把新轮次文本判成实时工具续接。
    let tailIndex = payload.messages.length - 1;
    let hasTrailingSystemMessage = false;
    while (tailIndex >= 0 && payload.messages[tailIndex]?.role === "system") {
      hasTrailingSystemMessage = true;
      tailIndex--;
    }
    const last = tailIndex >= 0 ? payload.messages[tailIndex] : undefined;
    if (
      last?.role === "user" &&
      Array.isArray(last.content) &&
      last.content.length &&
      last.content.some((item: { type?: string }) => item?.type === "tool_result")
    ) {
      ids = last.content
        .filter((item: { type?: string }) => item?.type === "tool_result")
        .map((item: { tool_use_id?: unknown }) => item.tool_use_id);
      hasTrailingNonToolResultBlock =
        hasTrailingSystemMessage ||
        last.content.some((item: { type?: string }) => item?.type !== "tool_result");
    } else if (last?.role === "tool") {
      for (let index = tailIndex; index >= 0 && payload.messages[index]?.role === "tool"; index--)
        ids.push(payload.messages[index].tool_call_id);
      hasTrailingNonToolResultBlock = hasTrailingSystemMessage;
    }
  } else if (Array.isArray(payload.input)) {
    for (
      let index = payload.input.length - 1;
      index >= 0 && payload.input[index]?.type === "function_call_output";
      index--
    )
      ids.push(payload.input[index].call_id);
  }
  const fact: RequestToolContinuationFact = {
    sessionScope: createHash("sha256").update(sessionKey.trim()).digest("hex"),
    model: payload.model,
    toolIds: ids as string[],
    ...(hasTrailingNonToolResultBlock ? { hasTrailingNonToolResultBlock: true } : {}),
  };
  if (ids.length && validToolContinuation(fact)) return fact;
}
