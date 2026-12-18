import type { Logger, ModelInputMessage, ModelToolChoice, ModelToolContract } from "@lcode/contracts";

const MAX_VIOLATION_CACHE_ENTRIES = 128;
const VIOLATION_CACHE_TTL_MS = 10 * 60_000;

export type ToolChoiceConstraintKind = "none" | "required" | "tool";

export interface ToolChoiceViolationKey {
  providerId: string;
  modelId: string;
  providerKind: string;
  choiceKind: ToolChoiceConstraintKind;
}

export interface ToolChoiceViolationDetection {
  choiceKind: ToolChoiceConstraintKind;
  expectedToolName?: string;
  actualToolNames: string[];
  reason:
    | "tool_called_when_none"
    | "no_tool_called_when_required"
    | "expected_tool_not_called";
}

const recentViolations = new Map<string, number>();

function toCacheKey(key: ToolChoiceViolationKey): string {
  return `${key.providerId}|${key.modelId}|${key.providerKind}|${key.choiceKind}`;
}

function choiceKindOf(toolChoice?: ModelToolChoice): ToolChoiceConstraintKind | undefined {
  if (!toolChoice || toolChoice === "auto") return undefined;
  if (toolChoice === "none") return "none";
  if (toolChoice === "required") return "required";
  if (typeof toolChoice === "object" && toolChoice.type === "tool" && toolChoice.toolName) {
    return "tool";
  }
  return undefined;
}

function isNormalCompletionFinishReason(finishReason: string | undefined): boolean {
  if (!finishReason) return true;
  const normalized = finishReason.toLowerCase();
  return (
    normalized === "stop" ||
    normalized === "end_turn" ||
    normalized === "tool-calls" ||
    normalized === "tool_calls" ||
    normalized === "tool_use"
  );
}

/**
 * 检测模型在 HTTP 200 正常完成时是否违反显式 `toolChoice` 契约：
 * - `none`：仍发起了工具调用；
 * - `required`：正常停机却零工具调用；
 * - `{ type: "tool", toolName }`：未调用目标工具或仅调用了其它工具。
 */
export function detectToolChoiceViolation(input: {
  toolChoice?: ModelToolChoice;
  toolCalls?: readonly { name: string }[];
  finishReason?: string;
}): ToolChoiceViolationDetection | undefined {
  const kind = choiceKindOf(input.toolChoice);
  if (!kind) return undefined;
  const actualToolNames = (input.toolCalls ?? []).map((call) => call.name).filter(Boolean);

  if (kind === "none") {
    if (actualToolNames.length > 0) {
      return {
        choiceKind: "none",
        actualToolNames,
        reason: "tool_called_when_none",
      };
    }
    return undefined;
  }

  if (kind === "required") {
    if (actualToolNames.length === 0 && isNormalCompletionFinishReason(input.finishReason)) {
      return {
        choiceKind: "required",
        actualToolNames,
        reason: "no_tool_called_when_required",
      };
    }
    return undefined;
  }

  const expectedToolName =
    typeof input.toolChoice === "object" && input.toolChoice.type === "tool"
      ? input.toolChoice.toolName
      : undefined;
  if (!expectedToolName) return undefined;
  if (
    !actualToolNames.includes(expectedToolName) &&
    (actualToolNames.length > 0 || isNormalCompletionFinishReason(input.finishReason))
  ) {
    return {
      choiceKind: "tool",
      expectedToolName,
      actualToolNames,
      reason: "expected_tool_not_called",
    };
  }
  return undefined;
}

export function recordToolChoiceViolation(key: ToolChoiceViolationKey, now = Date.now()): void {
  const cacheKey = toCacheKey(key);
  recentViolations.delete(cacheKey);
  recentViolations.set(cacheKey, now + VIOLATION_CACHE_TTL_MS);
  if (recentViolations.size > MAX_VIOLATION_CACHE_ENTRIES) {
    for (const [k, expiresAt] of recentViolations) {
      if (expiresAt <= now || recentViolations.size > MAX_VIOLATION_CACHE_ENTRIES) {
        recentViolations.delete(k);
      }
      if (recentViolations.size <= MAX_VIOLATION_CACHE_ENTRIES) break;
    }
  }
}

export function hasRecentToolChoiceViolation(key: ToolChoiceViolationKey, now = Date.now()): boolean {
  const cacheKey = toCacheKey(key);
  const expiresAt = recentViolations.get(cacheKey);
  if (expiresAt === undefined) return false;
  if (expiresAt <= now) {
    recentViolations.delete(cacheKey);
    return false;
  }
  return true;
}

export function clearToolChoiceViolationCache(): void {
  recentViolations.clear();
}

export function observeToolChoiceCompletion(input: {
  providerId: string;
  modelId: string;
  providerKind: string;
  toolChoice?: ModelToolChoice;
  toolCalls?: readonly { name: string }[];
  finishReason?: string;
  logger?: Logger;
}): ToolChoiceViolationDetection | undefined {
  const violation = detectToolChoiceViolation({
    toolChoice: input.toolChoice,
    toolCalls: input.toolCalls,
    finishReason: input.finishReason,
  });
  if (!violation) return undefined;
  recordToolChoiceViolation({
    providerId: input.providerId,
    modelId: input.modelId,
    providerKind: input.providerKind,
    choiceKind: violation.choiceKind,
  });
  // 仅记录路由标识与契约类别，不写入任何 prompt、工具参数或模型正文。
  input.logger?.warn("Model violated explicit tool_choice constraint; enabling request assist", {
    event: "model.tool_choice.violation",
    module: "adapters.model",
    providerId: input.providerId,
    modelId: input.modelId,
    providerKind: input.providerKind,
    choiceKind: violation.choiceKind,
    reason: violation.reason,
    actualToolCount: violation.actualToolNames.length,
  });
  return violation;
}

function messagesContainToolHistory(messages: readonly ModelInputMessage[]): boolean {
  for (const msg of messages) {
    if (msg.role === "tool") return true;
    if (msg.role === "assistant" && Array.isArray(msg.toolCalls) && msg.toolCalls.length > 0) {
      return true;
    }
  }
  return false;
}

function buildTailReminder(toolChoice: ModelToolChoice): string | undefined {
  if (toolChoice === "none") {
    return "[System constraint] Do NOT call any tools in this turn. Respond directly with final text only.";
  }
  if (toolChoice === "required") {
    return "[System constraint] You MUST call at least one available tool in this turn before replying.";
  }
  if (typeof toolChoice === "object" && toolChoice.type === "tool" && toolChoice.toolName) {
    return `[System constraint] You MUST invoke the "${toolChoice.toolName}" tool in this turn.`;
  }
  return undefined;
}

/**
 * 仅当当前 `(providerId, modelId, providerKind, choiceKind)` 命中近期违例缓存时介入：
 * - 无历史 tool-call/tool-result 时安全裁剪/收窄 `tools`，避免历史消息引用缺席工具触发 HTTP 400；
 * - 在请求尾部追加短契约提醒，完全保留前序消息前缀以保护 KV-Cache。
 */
export function applyToolChoiceViolationAssist(input: {
  providerId: string;
  modelId: string;
  providerKind: string;
  toolChoice?: ModelToolChoice;
  messages: ModelInputMessage[];
  tools?: ModelToolContract[];
  now?: number;
}): {
  assisted: boolean;
  messages: ModelInputMessage[];
  tools?: ModelToolContract[];
} {
  const kind = choiceKindOf(input.toolChoice);
  if (
    !kind ||
    !input.toolChoice ||
    !hasRecentToolChoiceViolation(
      {
        providerId: input.providerId,
        modelId: input.modelId,
        providerKind: input.providerKind,
        choiceKind: kind,
      },
      input.now,
    )
  ) {
    return { assisted: false, messages: input.messages, tools: input.tools };
  }

  const hasToolHistory = messagesContainToolHistory(input.messages);
  let nextTools = input.tools;
  if (!hasToolHistory) {
    if (kind === "none") {
      nextTools = undefined;
    } else if (
      kind === "tool" &&
      typeof input.toolChoice === "object" &&
      input.toolChoice.type === "tool" &&
      input.tools
    ) {
      const targetName = input.toolChoice.toolName;
      const narrowed = input.tools.filter((tool) => tool.name === targetName);
      if (narrowed.length > 0) nextTools = narrowed;
    }
  }

  const reminder = buildTailReminder(input.toolChoice);
  const nextMessages = reminder
    ? [...input.messages, { role: "user" as const, content: reminder }]
    : input.messages;

  return {
    assisted: true,
    messages: nextMessages,
    tools: nextTools,
  };
}
