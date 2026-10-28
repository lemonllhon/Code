import type { RuntimeMessageEntry } from "../agent/message-history.js";
import { isKnownSystemReminderSource } from "../agent/message-history.js";
import type { ContextSection } from "./types.js";
import { getSystemReminderDescriptor } from "../system-reminder/source.js";

const SOURCE_NAMES = [
  "base_prompt",
  "user_instructions",
  "memory_guidance",
  "memory_index",
  "skill_catalog",
  "project_memory_recall",
  "history_recall",
  "skill_body",
  "read_output",
  "shell_output",
  "search_output",
  "edit_receipt",
  "other_tool_output",
  "conversation",
  "other_attachment",
  "prefix_unattributed",
  "tool_prompt",
] as const;
type SourceName = (typeof SOURCE_NAMES)[number];

/** Numeric estimates from existing owners; no tokenization, serialization, filesystem or model I/O. */
export function collectContextSourceStatistics(
  sections: readonly ContextSection[],
  entries: readonly RuntimeMessageEntry[],
) {
  const sourceCharacters = Object.fromEntries(SOURCE_NAMES.map((name) => [name, 0])) as Record<
    SourceName,
    number
  >;
  for (const section of sections) {
    if (section.source === "request_user_context" && section.sourceCharacters) {
      sourceCharacters.user_instructions += section.sourceCharacters.userInstructions;
      sourceCharacters.memory_index += section.sourceCharacters.memoryIndex;
      sourceCharacters.base_prompt += Math.max(
        0,
        section.chars -
          section.sourceCharacters.userInstructions -
          section.sourceCharacters.memoryIndex,
      );
    } else
      sourceCharacters[
        section.source === "skills"
          ? "skill_catalog"
          : section.source === "memory"
            ? "memory_guidance"
            : section.source === "tools"
              ? "tool_prompt"
              : "base_prompt"
      ] += section.chars;
  }
  let historyWriteCalls = 0;
  let declaredEditReplacements = 0;
  let repeatedDeclaredPathEdits = 0;
  let investigationHandoffs = 0;
  let investigationEvidenceReferences = 0;
  const singleEditTargets = new Map<string | undefined, Set<string>>();
  for (const entry of entries) {
    if (
      entry.kind === "attachment" &&
      isKnownSystemReminderSource(entry.metadata.source) &&
      getSystemReminderDescriptor(entry.metadata.source).providerVisibility === "provider_hidden"
    )
      continue;
    const source = entry.metadata?.source;
    const isPrefix = source === "context_prefix" || source === "skills_listing";
    if (isPrefix) {
      if (sections.length === 0) sourceCharacters.prefix_unattributed += entryTextLength(entry);
      continue;
    }
    let category: SourceName;
    if (source === "memory_recall") category = "project_memory_recall";
    else if (source === "session_recall") category = "history_recall";
    else if (entry.kind === "attachment") category = "other_attachment";
    else if (entry.message.role === "tool") category = toolCategory(entry.message.toolName);
    else category = "conversation";
    sourceCharacters[category] += entryTextLength(entry);
    if (entry.kind !== "attachment" && entry.message.role === "assistant") {
      for (const call of entry.message.toolCalls ?? []) {
        if (call.name === "Agent" || call.name === "Task") {
          const input = call.input as { investigation?: { evidence?: unknown } } | null;
          if (input?.investigation) {
            investigationHandoffs++;
            if (Array.isArray(input.investigation.evidence))
              investigationEvidenceReferences += input.investigation.evidence.length;
          }
        }
        if (call.name !== "Edit" && call.name !== "Write") continue;
        historyWriteCalls++;
        if (call.name === "Edit") {
          const input = call.input as {
            additional_edits?: unknown;
            file_path?: unknown;
            projectMemberId?: unknown;
          } | null;
          declaredEditReplacements +=
            1 +
            (input && Array.isArray(input.additional_edits) ? input.additional_edits.length : 0);
          if (
            input &&
            !Array.isArray(input.additional_edits) &&
            typeof input.file_path === "string"
          ) {
            // 仅统计同一声明 selector/path 的重复意图，不把它当作真实文件身份或执行去重。
            const member =
              typeof input.projectMemberId === "string" ? input.projectMemberId : undefined;
            const paths = singleEditTargets.get(member) ?? new Set<string>();
            if (paths.has(input.file_path)) repeatedDeclaredPathEdits++;
            paths.add(input.file_path);
            singleEditTargets.set(member, paths);
          }
        }
      }
    }
  }
  return {
    sourceCharacters,
    sourceEntryCount: entries.length,
    historyWriteCalls,
    declaredEditReplacements,
    repeatedDeclaredPathEdits,
    investigationHandoffs,
    investigationEvidenceReferences,
    characterMethod: "source_text_estimate" as const,
    projectionBoundary: "before_provider_merge" as const,
  };
}

function toolCategory(name: string | undefined): SourceName {
  switch (name) {
    case "Glob":
    case "Grep":
      return "search_output";
    case "Skill":
      return "skill_body";
    case "Read":
      return "read_output";
    case "Bash":
      return "shell_output";
    case "Edit":
    case "Write":
      return "edit_receipt";
    default:
      return "other_tool_output";
  }
}

function entryTextLength(entry: RuntimeMessageEntry): number {
  if (entry.kind === "attachment") return entry.content.length;
  const content = entry.message.content;
  if (typeof content === "string") return content.length;
  // 媒体负载不能为统计被解码/序列化；只读取已有文本块长度。
  return content.reduce((sum, part) => sum + (part.type === "text" ? part.text.length : 0), 0);
}
