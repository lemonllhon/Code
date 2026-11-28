import type {
  ReadSessionContextInput,
  ReadSessionContextOutput,
  SessionInfo,
} from "@lcode/contracts";
import { truncateText } from "./utils.js";
import {
  sessionContextPrefix,
  outputCharBudgetFromMaxTokens,
  type SessionContextMaterial,
} from "./read-session-context.js";

export function buildReadSessionContextOutput(input: {
  content: string;
  error?: string;
  material: SessionContextMaterial;
  parsed: ReadSessionContextInput;
  session: SessionInfo;
  source: ReadSessionContextOutput["source"];
  truncated: boolean;
}): ReadSessionContextOutput {
  const budget = sessionContextBodyBudget(input.parsed);
  const content = truncateText(input.content, budget);
  const cited = input.source === "lite" ? new Set(content.match(/[\w.-]+/gu)) : undefined;
  const references = cited
    ? input.material.chunks.flatMap((chunk) =>
        chunk.references.filter((ref) => cited.has(ref.messageId)),
      )
    : input.material.references;
  return {
    status: "success",
    sessionId: input.session.id,
    title: input.session.title,
    directory: input.session.directory,
    path: input.session.path,
    strategy: input.parsed.strategy,
    query: input.parsed.query,
    source: input.source,
    content,
    messageCount: input.material.messageCount,
    selectedMessageCount: references.length,
    truncated: input.truncated || content.length < input.content.length,
    error: input.error,
    references,
  };
}

export function sessionContextBodyBudget(parsed: ReadSessionContextInput): number {
  // 胶囊引用与正文共享交付预算，引用格式由现有 capsule ID 契约固定。
  const budget = outputCharBudgetFromMaxTokens(parsed.maxTokens);
  const capsule =
    parsed.capsuleId ?? (parsed.persistCapsule ? "capsule_" + "0".repeat(32) : undefined);
  const scope = {
    sessionId: parsed.sessionId,
    capsuleId: capsule,
    sourceVersion: parsed.strategy === "handoff" ? "0".repeat(64) : undefined,
  };
  const prefix = sessionContextPrefix(budget, scope, "fallback", true);
  return budget - prefix.length;
}
