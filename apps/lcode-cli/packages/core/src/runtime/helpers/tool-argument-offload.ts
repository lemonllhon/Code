import type { ModelInputMessage } from "../../agent/message-history.js";

export const OFFLOADABLE_WRITE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit",
]);

export const DEFAULT_TOOL_ARG_OFFLOAD_MIN_CHARS = 16_000;
export const DEFAULT_TOOL_ARG_KEEP_RECENT_GROUPS = 2;
export const DEFAULT_TOOL_ARG_MAX_RETAINED_CHARS = 120_000;

const SUMMARY_NORMAL_MAX_STRING_CHARS = 4_000;
const SUMMARY_AGGRESSIVE_MAX_STRING_CHARS = 1_200;
const SUMMARY_NORMAL_MAX_INPUT_CHARS = 8_000;
const SUMMARY_AGGRESSIVE_MAX_INPUT_CHARS = 2_400;
const MAX_FOLD_DEPTH = 8;

export interface ToolArgumentOffloadOptions {
  minChars?: number;
  keepRecentGroups?: number;
  maxRetainedChars?: number;
}

export interface ToolArgumentOffloadResult {
  messages: ModelInputMessage[];
  offloadedCalls: number;
  savedChars: number;
}

interface OffloadCandidate {
  callIndex: number;
  serializedChars: number;
  filePath?: string;
  originalLines?: number;
}

/**
 * 原因：历史已成功的 Write/Edit 工具调用参数（toolCalls[].input）此前永不卸载，
 * 多次整文件写入会在上下文中永久滞留数百万字符，反复触发超窗并让压缩保留尾失效。
 * 修复依据：仅在发往模型的投影层执行滑窗卸载（绝不改写 canonical MessageHistory 或 SessionStore），
 * 仅针对已配对成功工具结果的大写入调用；失败/未完成调用与小编辑保持原样，活体与冷恢复投影一致。
 */
export function projectOversizedHistoricalWriteArguments(
  messages: readonly ModelInputMessage[],
  options: ToolArgumentOffloadOptions = {},
): ToolArgumentOffloadResult {
  const minChars = positiveInt(options.minChars, DEFAULT_TOOL_ARG_OFFLOAD_MIN_CHARS);
  const keepRecentGroups = nonNegativeInt(
    options.keepRecentGroups,
    DEFAULT_TOOL_ARG_KEEP_RECENT_GROUPS,
  );
  const maxRetainedChars = nonNegativeInt(
    options.maxRetainedChars,
    DEFAULT_TOOL_ARG_MAX_RETAINED_CHARS,
  );

  if (!hasAnyWriteToolCall(messages)) {
    return { messages: messages as ModelInputMessage[], offloadedCalls: 0, savedChars: 0 };
  }

  const succeededToolCallIds = collectSucceededToolCallIds(messages);
  if (succeededToolCallIds.size === 0) {
    return { messages: messages as ModelInputMessage[], offloadedCalls: 0, savedChars: 0 };
  }

  const offloadByMessage = new Map<number, Map<number, OffloadCandidate>>();
  let retainedGroups = 0;
  let retainedChars = 0;

  for (let msgIndex = messages.length - 1; msgIndex >= 0; msgIndex -= 1) {
    const message = messages[msgIndex];
    if (!message || message.role !== "assistant" || !message.toolCalls?.length) continue;

    const candidates: OffloadCandidate[] = [];
    let groupChars = 0;
    for (let callIndex = 0; callIndex < message.toolCalls.length; callIndex += 1) {
      const call = message.toolCalls[callIndex];
      if (!call || !OFFLOADABLE_WRITE_TOOL_NAMES.has(call.name)) continue;
      if (!succeededToolCallIds.has(call.id)) continue;
      if (estimateRoughChars(call.input, minChars + 1) <= minChars) continue;

      const serialized = safeJsonStringify(call.input);
      if (serialized.length <= minChars) continue;
      candidates.push({
        callIndex,
        serializedChars: serialized.length,
        filePath: extractToolInputFilePath(call.input),
        originalLines: extractPrimaryContentLineCount(call.input),
      });
      groupChars += serialized.length;
    }

    if (candidates.length === 0) continue;

    if (retainedGroups < keepRecentGroups && retainedChars + groupChars <= maxRetainedChars) {
      retainedGroups += 1;
      retainedChars += groupChars;
      continue;
    }

    const byCall = new Map<number, OffloadCandidate>();
    for (const candidate of candidates) {
      byCall.set(candidate.callIndex, candidate);
    }
    offloadByMessage.set(msgIndex, byCall);
  }

  if (offloadByMessage.size === 0) {
    return { messages: messages as ModelInputMessage[], offloadedCalls: 0, savedChars: 0 };
  }

  let offloadedCalls = 0;
  let savedChars = 0;
  const projected = messages.map((message, msgIndex): ModelInputMessage => {
    const byCall = offloadByMessage.get(msgIndex);
    if (!byCall || !message.toolCalls) return message;

    const nextToolCalls = message.toolCalls.map((call, callIndex) => {
      const candidate = byCall.get(callIndex);
      if (!candidate) return call;
      const stub = buildOmittedToolArgumentsStub(call.name, candidate);
      const stubChars = safeJsonStringify(stub).length;
      offloadedCalls += 1;
      savedChars += Math.max(0, candidate.serializedChars - stubChars);
      return { ...call, input: stub };
    });

    return { ...message, toolCalls: nextToolCalls };
  });

  return { messages: projected, offloadedCalls, savedChars };
}

/**
 * 原因：compact 摘要转写此前原样 JSON.stringify 全部 toolCalls[].input，单次大写入即可令摘要请求自身超窗。
 * 修复依据：仅在摘要转写投影中折叠超长字符串参数并限制单个工具参数 JSON 总长，保留路径、字符/行数与首尾预览。
 */
export function foldToolInputForCompactSummary(
  toolName: string,
  input: unknown,
  options: { aggressive?: boolean } = {},
): unknown {
  const aggressive = options.aggressive === true;
  const maxStringChars = aggressive
    ? SUMMARY_AGGRESSIVE_MAX_STRING_CHARS
    : SUMMARY_NORMAL_MAX_STRING_CHARS;
  const maxInputChars = aggressive
    ? SUMMARY_AGGRESSIVE_MAX_INPUT_CHARS
    : SUMMARY_NORMAL_MAX_INPUT_CHARS;

  if (estimateRoughChars(input, maxStringChars + 1) <= maxStringChars) {
    const serialized = safeJsonStringify(input);
    if (serialized.length <= maxInputChars) return input;
  }

  const folded = foldNestedStrings(input, maxStringChars, 0);
  const foldedJson = safeJsonStringify(folded);
  if (foldedJson.length <= maxInputChars) {
    return folded;
  }

  const rawJson = safeJsonStringify(input);
  const filePath = extractToolInputFilePath(input);
  const previewBudget = Math.max(256, maxInputChars - 256);
  return {
    ...(filePath ? { file_path: filePath } : {}),
    _lcode_folded_summary_input: true,
    tool: toolName,
    originalChars: rawJson.length,
    preview: foldLongStringHeadTail(rawJson, previewBudget),
  };
}

export function foldTextForCompactSummary(text: string, maxChars = 12_000): string {
  if (text.length <= maxChars) return text;
  return foldLongStringHeadTail(text, maxChars);
}

function buildOmittedToolArgumentsStub(
  toolName: string,
  candidate: OffloadCandidate,
): Record<string, unknown> {
  return {
    ...(candidate.filePath ? { file_path: candidate.filePath } : {}),
    _lcode_omitted_tool_arguments: true,
    tool: toolName,
    originalChars: candidate.serializedChars,
    ...(candidate.originalLines !== undefined ? { originalLines: candidate.originalLines } : {}),
    note: "Historical succeeded file-write arguments omitted from active context; use Read if you need the current file contents.",
  };
}

function hasAnyWriteToolCall(messages: readonly ModelInputMessage[]): boolean {
  for (const message of messages) {
    if (message.role !== "assistant" || !message.toolCalls?.length) continue;
    for (const call of message.toolCalls) {
      if (OFFLOADABLE_WRITE_TOOL_NAMES.has(call.name)) return true;
    }
  }
  return false;
}

// 用户消息的标准内容块不包含 tool_result；兼容数据必须逐字段验证，不能靠强制转换认定写入成功。
function succeededToolResultId(block: unknown): string | undefined {
  if (
    !block ||
    typeof block !== "object" ||
    !("type" in block) ||
    block.type !== "tool_result" ||
    ("isError" in block && block.isError === true) ||
    ("is_error" in block && block.is_error === true) ||
    !("toolCallId" in block) ||
    typeof block.toolCallId !== "string"
  ) {
    return undefined;
  }
  return block.toolCallId;
}

function collectSucceededToolCallIds(messages: readonly ModelInputMessage[]): Set<string> {
  const succeeded = new Set<string>();
  for (const message of messages) {
    if (message.role === "tool") {
      if (
        message.isError !== true &&
        typeof message.toolCallId === "string" &&
        message.toolCallId
      ) {
        succeeded.add(message.toolCallId);
      }
      continue;
    }
    if (message.role === "user" && Array.isArray(message.content)) {
      for (const block of message.content) {
        const id = succeededToolResultId(block);
        if (id) succeeded.add(id);
      }
    }
  }
  return succeeded;
}

function extractToolInputFilePath(input: unknown): string | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const record = input as Record<string, unknown>;
  for (const key of ["file_path", "path", "notebook_path", "filePath"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

function extractPrimaryContentLineCount(input: unknown): number | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const record = input as Record<string, unknown>;
  for (const key of ["content", "new_string", "new_source"]) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) {
      return countLines(value);
    }
  }
  return undefined;
}

function foldNestedStrings(value: unknown, maxStringChars: number, depth: number): unknown {
  if (typeof value === "string") {
    return value.length > maxStringChars ? foldLongStringHeadTail(value, maxStringChars) : value;
  }
  if (value === null || typeof value !== "object" || depth >= MAX_FOLD_DEPTH) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => foldNestedStrings(item, maxStringChars, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    out[key] = foldNestedStrings(entry, maxStringChars, depth + 1);
  }
  return out;
}

function foldLongStringHeadTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const lineCount = countLines(text);
  const headChars = Math.max(64, Math.floor(maxChars * 0.6));
  const tailChars = Math.max(32, Math.floor(maxChars * 0.25));
  if (headChars + tailChars >= text.length) return text;
  const omittedChars = text.length - headChars - tailChars;
  return (
    text.slice(0, headChars) +
    `\n... [omitted ${omittedChars} chars across ${lineCount} lines for compact summary] ...\n` +
    text.slice(-tailChars)
  );
}

function estimateRoughChars(value: unknown, stopAt: number, depth = 0): number {
  if (value === null || value === undefined) return 4;
  if (typeof value === "string") return value.length + 2;
  if (typeof value === "number" || typeof value === "boolean") return 8;
  if (typeof value !== "object" || depth >= MAX_FOLD_DEPTH) return 16;
  let total = 2;
  if (Array.isArray(value)) {
    for (const item of value) {
      total += estimateRoughChars(item, stopAt - total, depth + 1) + 1;
      if (total >= stopAt) return total;
    }
    return total;
  }
  for (const [key, entry] of Object.entries(value)) {
    total += key.length + 4 + estimateRoughChars(entry, stopAt - total, depth + 1);
    if (total >= stopAt) return total;
  }
  return total;
}

function countLines(text: string): number {
  let lines = 1;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) lines += 1;
  }
  return lines;
}

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value ?? "");
  }
}

function positiveInt(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.floor(value);
}

function nonNegativeInt(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value < 0) return fallback;
  return Math.floor(value);
}
