import { type MessagePart } from "@lcode/contracts";
import { safeJson, truncateText } from "./utils.js";

// 旧内部消息有时仅留下完整包装。真实用户可以讨论甚至逐字引用该包装。
export const LEGACY_REMINDER_WRAPPER =
  /^\s*<system-reminder(?:\s[^>]*)?>[\s\S]*<\/system-reminder>\s*$/iu;
const TOOL_INPUT_PREVIEW_CHARS = 900;
const TOOL_OUTPUT_PREVIEW_CHARS = 1600;
export const TEXT_PART_PREVIEW_CHARS = 3000;
const FILE_PREVIEW_CHARS = 1600;

const SKIPPED_SYNTHETIC_TEXT_SOURCES = new Set([
  "background_task",
  "subagent_message",
  "diagnostics",
  "goal_state_change",
  "hook_context",
  "model_anomaly",
  "queued_system_notification",
  "runtime_mode",
  "todo_reminder",
]);

export function formatPartForContext(
  part: MessagePart,
  userText = false,
  query = "",
): string | null {
  switch (part.type) {
    case "text":
      if (part.ignored) return null;
      if ((!userText || part.synthetic) && LEGACY_REMINDER_WRAPPER.test(part.text)) return null;
      if (part.synthetic && shouldSkipSyntheticTextPart(part.metadata?.source)) return null;
      return query
        ? queryExcerpt(part.text, TEXT_PART_PREVIEW_CHARS, query)
        : truncateText(part.text, TEXT_PART_PREVIEW_CHARS);
    case "file":
      return formatFilePart(part);
    case "agent":
      return `[Selected agent: ${part.name}]`;
    case "subtask":
      return [
        `[Subtask: ${part.description}]`,
        part.command ? `command: ${part.command}` : undefined,
        `prompt: ${truncateText(part.prompt, TEXT_PART_PREVIEW_CHARS)}`,
      ]
        .filter(Boolean)
        .join("\n");
    case "tool":
      return formatToolPart(part);
    case "patch":
      return `Patch files: ${part.files.join(", ")}`;
    case "compaction":
      return part.timelineText ?? part.reason ?? null;
    case "retry":
      return `Retry ${part.attempt}: ${part.error.name}`;
    case "step-finish":
      return `Step finished: ${part.reason}`;
    case "reasoning":
    case "snapshot":
    case "step-start":
    case "timeline":
      return null;
  }
}

export function dedupeParts(parts: MessagePart[]): MessagePart[] {
  return [...new Map(parts.map((part) => [part.id, part])).values()];
}

function shouldSkipSyntheticTextPart(source: unknown): boolean {
  return typeof source === "string" && SKIPPED_SYNTHETIC_TEXT_SOURCES.has(source);
}

function formatFilePart(part: Extract<MessagePart, { type: "file" }>): string {
  const path = fileSourcePath(part);
  const preview = part.metadata?.preview?.text ?? part.source?.text.value;
  const header = [
    "File attachment",
    part.filename ? `filename=${part.filename}` : undefined,
    `mime=${part.mime}`,
    path ? `path=${path}` : undefined,
  ]
    .filter(Boolean)
    .join(" ");

  if (!preview) return header;
  return [header, truncateText(preview, FILE_PREVIEW_CHARS)].join("\n");
}

function fileSourcePath(part: Extract<MessagePart, { type: "file" }>): string | undefined {
  if (!part.source) return undefined;
  if (part.source.type === "resource") return part.source.uri;
  return part.source.path;
}

function formatToolPart(part: Extract<MessagePart, { type: "tool" }>): string {
  const lines = [`Tool ${part.tool} ${part.state.status}`];
  if ("input" in part.state) {
    lines.push(`input: ${truncateText(safeJson(part.state.input), TOOL_INPUT_PREVIEW_CHARS)}`);
  }
  if (part.state.status === "completed") {
    lines.push(`output: ${truncateText(part.state.output, TOOL_OUTPUT_PREVIEW_CHARS)}`);
  } else if (part.state.status === "error") {
    lines.push(`error: ${truncateText(part.state.error, TOOL_OUTPUT_PREVIEW_CHARS)}`);
  } else if (part.state.status === "pending") {
    lines.push(`raw: ${truncateText(part.state.raw, TOOL_INPUT_PREVIEW_CHARS)}`);
  }
  return lines.join("\n");
}

export function queryExcerpt(text: string, budget: number, query: string): string {
  if (text.length <= budget) return text;
  if (!query.trim()) return truncateText(text, budget);
  const lower = text.toLowerCase();
  const terms = [
    query.trim().toLowerCase(),
    ...(query.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []),
  ];
  let match = -1;
  for (const term of terms) {
    match = lower.indexOf(term);
    if (match >= 0) break;
  }
  const start = Math.min(text.length - budget, Math.max(0, match - Math.floor(budget / 4)));
  return truncateText(text.slice(start), budget);
}
