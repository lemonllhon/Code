import { CoreErrorType } from "@lcode/contracts";
import type { ExecutableToolCall, ToolExecutionResult } from "../types.js";

const DEFAULT_THRESHOLDS = [3, 5, 8] as const;
const DEFAULT_ARGUMENTS_PREVIEW_CHARS = 500;

/** 透明记账工具：既不递增也不打断连续调用链，防止 Grep -> TodoWrite -> Grep 洗白死循环。 */
const TRANSPARENT_BOOKKEEPING_TOOLS = new Set(["TodoWrite", "TodoRead"]);

function sortJsonValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortJsonValue(item, seen));
  }
  if (value !== null && typeof value === "object") {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = sortJsonValue(record[key], seen);
    }
    return sorted;
  }
  return value;
}

export function canonicalizeToolArguments(input: unknown): string {
  try {
    return JSON.stringify(sortJsonValue(input)) ?? String(input);
  } catch {
    return String(input);
  }
}

function previewArguments(canonical: string, cap = DEFAULT_ARGUMENTS_PREVIEW_CHARS): string {
  if (canonical.length <= cap) return canonical;
  return `${canonical.slice(0, cap)}… (+${canonical.length - cap} more chars)`;
}

function isProgressingStateWait(toolName: string, result: ToolExecutionResult): boolean {
  if (!result.success) return false;
  if (toolName === "AskUserQuestion") return true;
  if (toolName === "TaskOutput" && result.output && typeof result.output === "object") {
    const task = (result.output as { task?: Record<string, unknown> | null }).task;
    if (!task) return false;
    // 任务已进入终态，或本次游标确实读到了新增字节，属于合法跟进，重置计数链。
    if (typeof task.status === "string" && task.status !== "running") return true;
    if (
      typeof task.cursorStart === "number" &&
      typeof task.nextCursor === "number" &&
      task.nextCursor > task.cursorStart
    ) {
      return true;
    }
    if (
      task.cursorStart === undefined &&
      typeof task.output === "string" &&
      task.output.trim().length > 0
    ) {
      return true;
    }
  }
  return false;
}

function buildReminderXml(toolName: string, count: number, canonicalArgs: string): string {
  if (count === DEFAULT_THRESHOLDS[0]) {
    return [
      "<system-reminder>",
      `You have called \`${toolName}\` ${count} times consecutively with identical arguments. Carefully inspect the previous result or error before repeating it — if it is failing, denied, or returning no new information, change your approach or arguments instead of repeating the exact same call.`,
      "</system-reminder>",
    ].join("\n");
  }
  return [
    "<system-reminder>",
    "Repeated tool call loop detected:",
    `- tool: ${toolName}`,
    `- consecutive_calls: ${count}`,
    `- arguments: ${previewArguments(canonicalArgs)}`,
    `These identical calls are not making progress. Do not call \`${toolName}\` with these exact arguments again; choose a different action, adjust arguments, or report the blocker to the user.`,
    "</system-reminder>",
  ].join("\n");
}

function appendReminderToModelContent(
  result: ToolExecutionResult,
  reminderXml: string,
): ToolExecutionResult {
  if (Array.isArray(result.modelContent)) {
    return {
      ...result,
      modelContent: [...result.modelContent, { text: `\n\n${reminderXml}`, type: "text" }],
    };
  }
  const baseText =
    typeof result.modelContent === "string" && result.modelContent.length > 0
      ? result.modelContent
      : !result.success && result.error?.message
        ? result.error.message
        : typeof result.output === "string"
          ? result.output
          : result.output !== undefined
            ? (JSON.stringify(result.output) ?? "")
            : "";

  return {
    ...result,
    modelContent: baseText.length > 0 ? `${baseText}\n\n${reminderXml}` : reminderXml,
  };
}

export class RepeatToolCallTracker {
  private chain: { count: number; key: string } | undefined;
  private readonly thresholdSet = new Set<number>(DEFAULT_THRESHOLDS);

  reset(): void {
    this.chain = undefined;
  }

  observeAndEnrich(
    toolCall: ExecutableToolCall,
    result: ToolExecutionResult,
  ): ToolExecutionResult {
    // 用户主动取消不属于模型重复死循环。
    if (result.error?.type === CoreErrorType.ToolCancelled) {
      return result;
    }

    const effectiveName = result.toolName || toolCall.name;
    if (isProgressingStateWait(effectiveName, result)) {
      this.chain = undefined;
      return result;
    }
    if (TRANSPARENT_BOOKKEEPING_TOOLS.has(effectiveName)) {
      return result;
    }

    const canonicalArgs = canonicalizeToolArguments(toolCall.input);
    const key = JSON.stringify([effectiveName, canonicalArgs]);
    const nextCount = this.chain && this.chain.key === key ? this.chain.count + 1 : 1;
    this.chain = { count: nextCount, key };

    if (!this.thresholdSet.has(nextCount)) {
      return result;
    }
    return appendReminderToModelContent(
      result,
      buildReminderXml(effectiveName, nextCount, canonicalArgs),
    );
  }
}
