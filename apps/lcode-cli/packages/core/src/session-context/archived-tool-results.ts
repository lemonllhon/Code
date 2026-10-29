import {
  selectActiveConversationBranch,
  type ReadSessionContextInput,
  type ReadSessionContextOutput,
} from "@lcode/contracts";
import type { ScopedSessionContextSnapshot } from "./read-session-context-snapshot.js";
import { outputCharBudgetFromMaxTokens } from "./read-session-context.js";
import { toolResultContentHash } from "../compact/tool-result-reference.js";

const DEFAULT_ARCHIVE_LINES = 2_000;
const MAX_ARCHIVE_OUTPUT_CHARACTERS = 16_000;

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
  const parts = new Map(
    branch
      .filter((message) => message.info.semantics?.providerVisibility !== "hidden")
      .flatMap((message) => message.parts)
      .filter((part) => part.type === "tool" && wanted.has(part.callID))
      .map((part) => [part.type === "tool" ? part.callID : "", part]),
  );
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
    const part = parts.get(reference.toolCallId);
    if (
      !part ||
      part.type !== "tool" ||
      part.state.status !== "completed" ||
      toolResultContentHash(part.state.output) !== reference.contentHash
    ) {
      const notice = `Tool result ${reference.toolCallId}: unavailable (missing, changed, or outside the active branch).`;
      chunks.push(notice.slice(0, remaining));
      remaining = Math.max(0, remaining - notice.length - 2);
      continue;
    }
    const lines = part.state.output.split(/\r?\n/);
    const start = reference.startLine ?? 1;
    const selected = lines.slice(
      start - 1,
      start - 1 + (reference.maxLines ?? DEFAULT_ARCHIVE_LINES),
    );
    const heading = `Historical ${part.tool} result ${part.callID}, lines ${start}-${start + selected.length - 1} of ${lines.length}:\n`;
    const text = heading + selected.map((line, index) => `${start + index}\t${line}`).join("\n");
    chunks.push(text.slice(0, remaining));
    truncated ||= text.length > remaining || start + selected.length - 1 < lines.length;
    remaining = Math.max(0, remaining - text.length - 2);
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
