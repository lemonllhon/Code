import {
  type MessageWithParts,
  type ReadSessionContextInput,
  type ReadSessionContextOutput,
  type ReadSessionContextReference,
  type SessionInfo,
} from "@lcode/contracts";
import { activeSessionMessagesForSession } from "./active-session-messages.js";
import {
  dedupeParts,
  formatPartForContext,
  queryExcerpt,
  TEXT_PART_PREVIEW_CHARS,
} from "./parts.js";
import { truncateText } from "./utils.js";
export {
  buildReferencedSessionContextReminderBody,
  extractSessionReferences,
} from "./references.js";
export { canReadSessionContextFromWorkspace } from "./workspace-session-scope.js";

const DEFAULT_OUTPUT_CHAR_BUDGET = 24_000;
const MAX_OUTPUT_CHAR_BUDGET = 48_000;
const MAX_LITE_INPUT_CHARS = 80_000;
const MAX_LITE_CHUNKS = 5;
const MAX_CHUNK_CHARS = 28_000;

export interface SessionContextMaterial {
  allContent: string;
  allContentChars: number;
  chunks: TranscriptChunk[];
  localContent: string;
  messageCount: number;
  readableMessageCount: number;
  references: ReadSessionContextReference[];
  selectedChunks: TranscriptChunk[];
  selectedMessageCount: number;
  truncated: boolean;
}

export interface TranscriptChunk {
  index: number;
  startMessageIndex: number;
  endMessageIndex: number;
  messageCount: number;
  content: string;
  searchText: string;
  score: number;
  references: ReadSessionContextReference[];
}

interface MessageSnippet {
  previewTruncated: boolean;
  index: number;
  role: "user" | "assistant";
  content: string;
  searchText: string;
  score: number;
  references: ReadSessionContextReference[];
}

export function buildSessionContextMaterial(input: {
  messages: MessageWithParts[];
  query: string;
  session: SessionInfo;
  strategy: ReadSessionContextInput["strategy"];
  outputCharBudget?: number;
}): SessionContextMaterial {
  const outputCharBudget = clampOutputCharBudget(input.outputCharBudget);
  const activeMessages = activeSessionMessagesForSession(input.messages, input.session);
  const snippets = activeMessages
    .map((message, index) =>
      formatMessageSnippet(message, index, input.strategy === "relevant" ? input.query : ""),
    )
    .filter((snippet): snippet is MessageSnippet => snippet !== null);
  const scoredSnippets = scoreSnippets(snippets, input.query);
  const allContent = formatSessionTranscript(input.session, scoredSnippets, {
    query: input.query,
    strategy: input.strategy,
  });
  const chunks = buildTranscriptChunks(scoredSnippets);
  const selectedChunks = selectChunks(chunks, input.strategy);
  const { selected: selectedSnippets, clipped } = selectSnippets(
    scoredSnippets,
    input.strategy,
    outputCharBudget,
    input.query,
  );
  const localContent = selectedSnippets.length
    ? selectedSnippets.map((snippet) => snippet.content).join("\n\n---\n\n")
    : truncateText("No transcript excerpt fits this query and budget.", outputCharBudget);

  return {
    allContent,
    allContentChars: allContent.length,
    chunks,
    localContent,
    messageCount: activeMessages.length,
    readableMessageCount: scoredSnippets.length,
    references: selectedSnippets.flatMap((snippet) => snippet.references),
    selectedChunks,
    selectedMessageCount: selectedSnippets.length,
    truncated: selectedSnippets.length < scoredSnippets.length || clipped,
  };
}

export function formatReadSessionContextModelContent(output: ReadSessionContextOutput): string {
  if (output.archivePage) return output.content;
  const budget = outputCharBudgetFromMaxTokens(output.maxTokens);
  const prefix = sessionContextPrefix(budget, output, output.source, output.truncated);
  return prefix + truncateText(output.content, budget - prefix.length);
}

export function formatLocalSessionNotFound(input: {
  query: string;
  sessionId: string;
  strategy: ReadSessionContextInput["strategy"];
}): ReadSessionContextOutput {
  return {
    status: "not_found",
    sessionId: input.sessionId,
    strategy: input.strategy,
    query: input.query,
    source: "none",
    content: `No persisted session was found for ${input.sessionId}.`,
    messageCount: 0,
    selectedMessageCount: 0,
    truncated: false,
  };
}

export function outputCharBudgetFromMaxTokens(maxTokens: number | undefined): number {
  if (maxTokens === undefined) return DEFAULT_OUTPUT_CHAR_BUDGET;
  return clampOutputCharBudget(maxTokens * 4);
}

export function liteInputCharBudget(): number {
  return MAX_LITE_INPUT_CHARS;
}

export function maxLiteChunks(): number {
  return MAX_LITE_CHUNKS;
}

function formatMessageSnippet(
  message: MessageWithParts,
  index: number,
  query: string,
): MessageSnippet | null {
  if (
    message.info.semantics?.transcriptVisibility === "hidden" ||
    (message.info.role === "user" &&
      (message.info.synthetic ||
        message.info.source ||
        message.info.visibility === "model-only" ||
        (message.info.semantics && message.info.semantics.origin !== "real_user")))
  ) {
    return null;
  }

  const partTexts: string[] = [];
  let previewTruncated = false;
  for (const part of dedupeParts(message.parts)) {
    const text = formatPartForContext(part, message.info.role === "user", query);
    if (!text?.trim()) continue;
    partTexts.push(text);
    if (part.type === "text" && part.text.length > TEXT_PART_PREVIEW_CHARS) previewTruncated = true;
  }
  if (partTexts.length === 0) return null;

  const role = message.info.role;
  const body = partTexts.join("\n\n");
  const content = [
    `[${index + 1}] ${role} ${message.info.id}`,
    `created: ${new Date(message.info.time.created).toISOString()}`,
    body,
  ].join("\n");

  return {
    index,
    role,
    content,
    previewTruncated,
    searchText: `${role}\n${body}`.toLowerCase(),
    score: 0,
    references: [
      {
        messageId: message.info.id,
        index,
        role,
      },
    ],
  };
}

function scoreSnippets(snippets: MessageSnippet[], query: string): MessageSnippet[] {
  const terms = tokenizeQuery(query);
  const normalizedQuery = query.trim().toLowerCase();
  return snippets.map((snippet) => ({
    ...snippet,
    score: scoreSearchText(snippet.searchText, normalizedQuery, terms) + snippet.index / 10000,
  }));
}

function tokenizeQuery(query: string): string[] {
  const normalized = query.toLowerCase();
  const matches = normalized.match(/[a-z0-9_./-]+|[\p{Script=Han}]+/gu) ?? [];
  const terms = new Set<string>();
  for (const match of matches) {
    if (match.length < 2) continue;
    terms.add(match);
    if (/^[\p{Script=Han}]+$/u.test(match) && match.length > 2) {
      for (let index = 0; index < match.length - 1; index++) {
        terms.add(match.slice(index, index + 2));
      }
    }
  }
  return [...terms];
}

function scoreSearchText(searchText: string, normalizedQuery: string, terms: string[]): number {
  let score = 0;
  if (normalizedQuery.length > 0 && searchText.includes(normalizedQuery)) {
    score += 20;
  }
  for (const term of terms) {
    if (!searchText.includes(term)) continue;
    score += 3 + Math.min(countOccurrences(searchText, term), 5);
  }
  return score;
}

function countOccurrences(text: string, term: string): number {
  let count = 0;
  let offset = 0;
  while (true) {
    const found = text.indexOf(term, offset);
    if (found < 0) return count;
    count++;
    offset = found + term.length;
  }
}

function selectSnippets(
  snippets: MessageSnippet[],
  strategy: ReadSessionContextInput["strategy"],
  budgetChars: number,
  query: string,
): { selected: MessageSnippet[]; clipped: boolean } {
  const positives = snippets.filter((snippet) => snippet.score >= 3);
  const ranked =
    strategy === "handoff"
      ? [...snippets].reverse()
      : [...(positives.length ? positives : snippets.slice(-12))].sort(
          (a, b) => b.score - a.score || b.index - a.index,
        );
  const selected: MessageSnippet[] = [];
  let remaining = budgetChars;
  let clipped = false;
  for (const snippet of ranked) {
    if (selected.length) remaining -= "\n\n---\n\n".length;
    // 先为高相关结果分配可交付的原文，再按时间排列，引用与实际返回的片段一致。
    const split = snippet.content.indexOf("\n", snippet.content.indexOf("\n") + 1) + 1;
    const heading = snippet.content.slice(0, split);
    if (remaining <= heading.length) break;
    const content =
      heading + queryExcerpt(snippet.content.slice(split), remaining - heading.length, query);
    clipped ||= snippet.previewTruncated || content.length !== snippet.content.length;
    selected.push({ ...snippet, content });
    remaining -= content.length;
  }
  return { selected: selected.sort((a, b) => a.index - b.index), clipped };
}

function buildTranscriptChunks(snippets: MessageSnippet[]): TranscriptChunk[] {
  const chunks: TranscriptChunk[] = [];
  let current: MessageSnippet[] = [];
  let currentChars = 0;

  for (const snippet of snippets) {
    if (current.length > 0 && currentChars + snippet.content.length > MAX_CHUNK_CHARS) {
      chunks.push(createChunk(chunks.length, current));
      current = [];
      currentChars = 0;
    }
    current.push(snippet);
    currentChars += snippet.content.length;
  }

  if (current.length > 0) {
    chunks.push(createChunk(chunks.length, current));
  }

  return chunks;
}

function createChunk(index: number, snippets: MessageSnippet[]): TranscriptChunk {
  const content = snippets.map((snippet) => snippet.content).join("\n\n---\n\n");
  return {
    index,
    startMessageIndex: snippets[0]!.index,
    endMessageIndex: snippets[snippets.length - 1]!.index,
    messageCount: snippets.length,
    content,
    searchText: snippets.map((snippet) => snippet.searchText).join("\n"),
    score: snippets.reduce((sum, snippet) => sum + snippet.score, 0),
    references: snippets.flatMap((snippet) => snippet.references),
  };
}

function selectChunks(
  chunks: TranscriptChunk[],
  strategy: ReadSessionContextInput["strategy"],
): TranscriptChunk[] {
  if (chunks.length <= MAX_LITE_CHUNKS) return chunks;
  if (strategy === "handoff") return chunks.slice(-MAX_LITE_CHUNKS);

  const byScore = [...chunks].sort((a, b) => b.score - a.score || b.index - a.index);
  const selected = new Map<number, TranscriptChunk>();
  for (const chunk of byScore.slice(0, MAX_LITE_CHUNKS - 1)) {
    selected.set(chunk.index, chunk);
  }
  selected.set(chunks[chunks.length - 1]!.index, chunks[chunks.length - 1]!);
  return [...selected.values()].sort((a, b) => a.index - b.index);
}

function formatSessionTranscript(
  session: SessionInfo,
  snippets: MessageSnippet[],
  options: {
    query: string;
    strategy: ReadSessionContextInput["strategy"];
  },
): string {
  const header = [
    "# Cleaned transcript",
    `Session: ${session.title} (${session.id})`,
    `Directory: ${session.directory}`,
    session.path ? `Path: ${session.path}` : undefined,
    `Strategy: ${options.strategy}`,
    `Query: ${options.query}`,
    "",
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");

  if (snippets.length === 0) {
    return `${header}No readable transcript content was found in the target session.`;
  }

  return header + snippets.map((snippet) => snippet.content).join("\n\n---\n\n");
}

/** 先给可操作的胶囊引用和裁剪提示留位，极小预算优先交付正文。 */
export function sessionContextPrefix(
  budget: number,
  scope: { sessionId: string; capsuleId?: string; sourceVersion?: string },
  source: string,
  truncated: boolean,
): string {
  const capsule =
    scope.capsuleId && scope.capsuleId.length + 2 <= budget ? "#" + scope.capsuleId + "\n" : "";
  const available = (budget - capsule.length) / 3;
  const version = scope.sourceVersion ? "\nSource version: " + scope.sourceVersion : "";
  const detail = " from " + scope.sessionId + version;
  const longestStatus = "[fallback, truncated]\n".length;
  if (longestStatus > available) return capsule;
  const label = source + (truncated ? ", truncated" : "");
  return capsule + "[" + label + (longestStatus + detail.length <= available ? detail : "") + "]\n";
}

function clampOutputCharBudget(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_OUTPUT_CHAR_BUDGET;
  return Math.max(0, Math.min(MAX_OUTPUT_CHAR_BUDGET, Math.floor(value)));
}
