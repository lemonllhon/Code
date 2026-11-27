import {
  selectActiveConversationBranch,
  type ReadSessionContextInput,
  type ReadSessionContextOutput,
  type ToolPart,
} from "@lcode/contracts";
import type { ScopedSessionContextSnapshot } from "./read-session-context-snapshot.js";
import { outputCharBudgetFromMaxTokens } from "./read-session-context.js";
import { toolResultContentHash } from "../compact/tool-result-reference.js";

const DEFAULT_ARCHIVE_LINES = 2_000;
const MAX_ARCHIVE_OUTPUT_CHARACTERS = 16_000;
const ARCHIVE_CONTINUATION_RESERVE = 100;

export function readArchivedToolResults(input: {
  snapshot: ScopedSessionContextSnapshot;
  parsed: ReadSessionContextInput;
}): ReadSessionContextOutput {
  const { session, messages } = input.snapshot;
  const revert = session.revert;
  // 原文回查保留 compact 之前的证据，但必须先裁掉 rewind 丢弃的分支。
  const branch = selectActiveConversationBranch(messages, {
    branchCutAfterMessageId: revert?.branchCutAfterMessageID,
    rewindCreatedMessageId: revert?.createdMessageID,
    rewindKeptMessageIds: revert?.keptMessageIDs,
    rewindTargetMessageId: revert?.targetMessageID,
  });
  const requested = input.parsed.toolResults ?? [];
  const wanted = new Set(requested.map((item) => item.toolCallId));
  const parts = new Map<string, ToolPart[]>();
  for (const message of branch) {
    if (message.info.semantics?.providerVisibility === "hidden") continue;
    for (const part of message.parts) {
      if (part.type !== "tool" || part.state.status !== "completed" || !wanted.has(part.callID))
        continue;
      const matches = parts.get(part.callID);
      if (matches) matches.push(part);
      else parts.set(part.callID, [part]);
    }
  }
  const references: NonNullable<ReadSessionContextOutput["references"]> = [];
  const chunks: string[] = [];
  const budget = Math.min(
    MAX_ARCHIVE_OUTPUT_CHARACTERS,
    outputCharBudgetFromMaxTokens(input.parsed.maxTokens),
  );
  let remaining = budget;
  let truncated = false;
  for (const reference of requested) {
    if (remaining <= 0) {
      truncated = true;
      break;
    }
    // 供应商重用调用 ID 时按原文哈希定位，不能让较新的 part 遮住另一个归档结果。
    const part = parts
      .get(reference.toolCallId)
      ?.find(
        (candidate) =>
          candidate.state.status === "completed" &&
          toolResultContentHash(candidate.state.output) === reference.contentHash,
      );
    if (!part || part.state.status !== "completed") {
      const notice = `Tool result ${reference.toolCallId}: unavailable (missing, changed, or outside the active branch).`;
      chunks.push(notice.slice(0, remaining));
      remaining = Math.max(0, remaining - notice.length - 2);
      continue;
    }
    const page = readArchivePage(part.tool, part.state.output, reference, remaining);
    if (!page.content) {
      truncated = true;
      break;
    }
    chunks.push(page.content);
    truncated ||= page.truncated;
    remaining = Math.max(0, remaining - page.content.length - 2);
    if (!page.matched) continue;
    references.push({
      messageId: part.messageID,
      partId: part.id,
      role: "assistant",
      reason: `Archived ${part.tool} output`,
    });
  }
  return {
    status: "success",
    sessionId: session.id,
    strategy: "relevant",
    query: input.parsed.query,
    source: "local",
    content: chunks.join("\n\n").slice(0, budget),
    messageCount: branch.length,
    selectedMessageCount: new Set(references.map((item) => item.messageId)).size,
    truncated,
    references,
  };
}

function readArchivePage(
  toolName: string,
  output: string,
  reference: NonNullable<ReadSessionContextInput["toolResults"]>[number],
  budget: number,
): { content: string; truncated: boolean; matched: boolean } {
  const lines = output.split(/\r?\n/u);
  const start = reference.startLine ?? 1;
  let offset = (reference.startColumn ?? 1) - 1;
  if (
    start > lines.length ||
    offset > lines[start - 1]!.length ||
    isLowSurrogate(lines[start - 1]!, offset)
  ) {
    const notice = `Tool result ${reference.toolCallId}: requested archive position is outside the valid range or splits a Unicode character.`;
    return { content: notice.length <= budget ? notice : "", truncated: false, matched: false };
  }
  const end = Math.min(start - 1 + (reference.maxLines ?? DEFAULT_ARCHIVE_LINES), lines.length);
  const heading = `Historical ${toolName} result ${reference.toolCallId}, starting at line ${start}, column ${offset + 1} of ${lines.length} lines:`;
  let content = heading;
  let line = start;
  for (; line <= end; line++) {
    const prefix = `\n${line}\t`;
    const text = lines[line - 1]!;
    const atLastLine = line === lines.length;
    const fullLength = content.length + prefix.length + text.length - offset;
    const available =
      budget -
      content.length -
      prefix.length -
      (atLastLine && fullLength <= budget ? 0 : ARCHIVE_CONTINUATION_RESERVE);
    if (available <= 0) break;
    if (text.length - offset > available) {
      let next = offset + available;
      // 按 UTF-16 切片时保留完整代理对，续读位置必须精确指向还未返回的正文。
      if (isLowSurrogate(text, next)) next--;
      if (next === offset) break;
      content += prefix + text.slice(offset, next);
      offset = next;
      break;
    }
    content += prefix + text.slice(offset);
    offset = 0;
  }
  if (content === heading) return { content: "", truncated: true, matched: false };
  const truncated = line <= lines.length;
  if (truncated)
    content += `\nContinue with startLine: ${line}, startColumn: ${offset + 1} for this reference.`;
  return { content, truncated, matched: true };
}

function isLowSurrogate(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  return code >= 0xdc00 && code <= 0xdfff;
}
