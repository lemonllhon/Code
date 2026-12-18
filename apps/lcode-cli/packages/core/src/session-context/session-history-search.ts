import {
  SESSION_HISTORY_SEARCH_PREVIEW_CHARACTER_LIMIT,
  SESSION_HISTORY_SEARCH_SESSION_CHARACTER_LIMIT,
  SESSION_HISTORY_SEARCH_TITLE_CHARACTER_LIMIT,
  type MessageWithParts,
  type SessionInfo,
  type SessionTaskType,
} from "@lcode/contracts";
import { tokenizeMemoryRecallText } from "../memory/recall/tokenizer.js";
import { selectMemoryExcerpt } from "../memory/recall/excerpt.js";
import { activeSessionMessagesForSession } from "./active-session-messages.js";
import {
  analyzeHistoryQuery,
  isSignalIdentifierToken,
  isTechnicalIdentifierToken,
} from "./session-history-query.js";
import { truncateText } from "./utils.js";

import { LEGACY_REMINDER_WRAPPER } from "./parts.js";

export const SESSION_HISTORY_SEARCH_TASK_TYPES = [
  "interactive",
  "fork",
  "workflow_parent",
] as const satisfies readonly SessionTaskType[];

const SESSION_HISTORY_SEARCH_TASK_TYPE_SET = new Set<SessionTaskType>(
  SESSION_HISTORY_SEARCH_TASK_TYPES,
);

export function isSessionHistorySearchTaskType(taskType: SessionTaskType): boolean {
  return SESSION_HISTORY_SEARCH_TASK_TYPE_SET.has(taskType);
}

export interface SessionHistoryProjection {
  activeMessageCount: number;
  projectedCharacterCount: number;
  searchText: string;
  truncated: boolean;
}

export interface SessionHistorySearchCandidate {
  projection: SessionHistoryProjection;
  session: SessionInfo;
}

export interface RankedSessionHistorySearchCandidate extends SessionHistorySearchCandidate {
  preview: string;
  previewTruncated: boolean;
  score: number;
  title: string;
}

export function projectSessionHistorySearchText(input: {
  characterLimit?: number;
  messages: MessageWithParts[];
  session: SessionInfo;
  query?: string;
  userMessagesOnly?: boolean;
}): SessionHistoryProjection {
  const characterLimit = clampProjectionCharacterLimit(input.characterLimit);
  const activeMessages = activeSessionMessagesForSession(input.messages, input.session);
  const chunks: string[] = [];
  const queryAnalysis = input.query ? analyzeHistoryQuery(input.query) : undefined;
  const queryTokens = input.query
    ? queryAnalysis && queryAnalysis.signalTokens.length > 0
      ? queryAnalysis.signalTokens
      : tokenizeMemoryRecallText(input.query)
    : [];
  let projectedCharacterCount = 0;
  let truncated = false;

  outer: for (const message of activeMessages) {
    const role = searchableRole(message);
    if (!role) continue;
    if (input.userMessagesOnly === true && role !== "user") continue;

    for (const part of message.parts) {
      if (
        part.type !== "text" ||
        part.ignored === true ||
        part.synthetic === true ||
        (role !== "user" && LEGACY_REMINDER_WRAPPER.test(part.text))
      ) {
        continue;
      }
      const text = part.text.trim();
      if (!text) continue;

      const chunk = `${role === "user" ? "User" : "Assistant"}: ${text}`;
      if (queryTokens.length > 0) {
        chunks.push(chunk);
        continue;
      }
      const separatorLength = chunks.length === 0 ? 0 : 2;
      const remaining = characterLimit - projectedCharacterCount - separatorLength;
      if (remaining <= 0) {
        truncated = true;
        break outer;
      }
      const admitted = truncateText(chunk, remaining);
      chunks.push(admitted);
      projectedCharacterCount += separatorLength + admitted.length;
      if (admitted.length < chunk.length) {
        truncated = true;
        break outer;
      }
    }
  }

  const fullText = chunks.join("\n\n");
  const searchText =
    queryTokens.length > 0 ? selectMemoryExcerpt(fullText, queryTokens, characterLimit) : fullText;
  return {
    activeMessageCount: activeMessages.length,
    projectedCharacterCount: queryTokens.length > 0 ? searchText.length : projectedCharacterCount,
    searchText,
    truncated: truncated || searchText.length < fullText.length,
  };
}

export type SessionHistorySearchMode = "explicit" | "auto_recall";

export function rankSessionHistorySearchCandidates(input: {
  candidates: readonly SessionHistorySearchCandidate[];
  mode?: SessionHistorySearchMode;
  previewCharacterLimit?: number;
  query: string;
}): RankedSessionHistorySearchCandidate[] {
  const mode = input.mode ?? "explicit";
  const analysis = analyzeHistoryQuery(input.query);
  const effectiveQuery = mode === "auto_recall" ? analysis.queryWithoutSessionIds : input.query;
  const normalizedQuery = effectiveQuery.normalize("NFKC").trim().toLowerCase();
  const queryTokens =
    analysis.signalTokens.length > 0
      ? analysis.signalTokens
      : [...new Set(tokenizeMemoryRecallText(effectiveQuery))];
  if (!normalizedQuery && queryTokens.length === 0) return [];
  const previewCharacterLimit = clampPreviewCharacterLimit(input.previewCharacterLimit);

  const prepared = input.candidates.map((candidate) => {
    const boundedTitle = candidate.session.title.slice(
      0,
      SESSION_HISTORY_SEARCH_TITLE_CHARACTER_LIMIT,
    );
    const title = boundedTitle.normalize("NFKC").toLowerCase();
    const searchText = candidate.projection.searchText.normalize("NFKC").toLowerCase();
    const titleTokens = new Set(tokenizeMemoryRecallText(boundedTitle));
    const documentTokens = countTokens([
      ...tokenizeMemoryRecallText(boundedTitle),
      ...tokenizeMemoryRecallText(candidate.projection.searchText),
    ]);
    return {
      boundedTitle,
      candidate,
      documentTokens,
      searchText,
      title,
      titleTokens,
    };
  });

  // 在候选集合内计算平滑 IDF，抑制常见词并提升技术标识符和稀有主题词区分度。
  const documentFrequency = new Map<string, number>();
  for (const token of queryTokens) {
    let df = 0;
    for (const entry of prepared) {
      if ((entry.documentTokens.get(token) ?? 0) > 0) df += 1;
    }
    documentFrequency.set(token, df);
  }
  const candidateCount = prepared.length;

  const ranked = prepared.flatMap(
    ({ boundedTitle, candidate, documentTokens, searchText, title, titleTokens }) => {
      const phraseHit = Boolean(
        normalizedQuery && `${title}\n${searchText}`.includes(normalizedQuery),
      );
      let score = phraseHit ? 20 : 0;
      let matchedTokenCount = 0;
      let matchedTitleTokenCount = 0;
      let matchedIdentifierCount = 0;
      let matchedTechnicalIdentifierCount = 0;

      for (const token of queryTokens) {
        const frequency = documentTokens.get(token) ?? 0;
        if (frequency === 0) continue;
        matchedTokenCount += 1;
        const inTitle = titleTokens.has(token);
        if (inTitle) matchedTitleTokenCount += 1;
        const isTech = isTechnicalIdentifierToken(token);
        if (isTech) matchedTechnicalIdentifierCount += 1;
        if (isSignalIdentifierToken(token)) matchedIdentifierCount += 1;

        const df = documentFrequency.get(token) ?? 1;
        const idf = roundScore(1 + Math.log((candidateCount + 1) / (df + 1)));
        const techBoost = isTech ? 1.35 : 1;
        score += roundScore((2 + Math.min(frequency, 5)) * idf * techBoost);
        if (inTitle) score += roundScore(3 * idf);
      }
      if (score <= 0) return [];

      // 自动召回宁缺毋滥：多词查询若无整句命中，要求至少命中 2 个信号词或强技术标识符/标题标识符，
      // 防止中文单二元组偶发重合把无关历史会话注入主上下文。
      if (mode === "auto_recall" && !phraseHit && queryTokens.length >= 2) {
        const meetsSignalGate =
          matchedTokenCount >= 2 ||
          matchedTechnicalIdentifierCount >= 1 ||
          (matchedIdentifierCount >= 1 && matchedTitleTokenCount >= 1);
        if (!meetsSignalGate) return [];
      }

      return [
        {
          ...candidate,
          preview: buildQueryCenteredPreview(
            candidate.projection.searchText,
            normalizedQuery,
            queryTokens,
            previewCharacterLimit,
          ),
          previewTruncated: candidate.projection.searchText.length > previewCharacterLimit,
          score: roundScore(score),
          title: boundedTitle,
        },
      ];
    },
  );

  ranked.sort((left, right) => {
    const scoreDifference = right.score - left.score;
    if (scoreDifference !== 0) return scoreDifference;
    const updatedDifference = right.session.time.updated - left.session.time.updated;
    if (updatedDifference !== 0) return updatedDifference;
    const leftId = String(left.session.id);
    const rightId = String(right.session.id);
    return leftId === rightId ? 0 : leftId < rightId ? -1 : 1;
  });
  return ranked;
}

function roundScore(value: number): number {
  return Math.round(value * 1_000) / 1_000;
}

export function searchableRole(message: MessageWithParts): "assistant" | "user" | undefined {
  const semantics = message.info.semantics;
  if (semantics?.transcriptVisibility === "hidden") return undefined;

  if (message.info.role === "user") {
    if (
      message.info.synthetic === true ||
      message.info.source !== undefined ||
      message.info.visibility === "model-only"
    ) {
      return undefined;
    }
    if (semantics && (semantics.origin !== "real_user" || semantics.uiVisibility !== "visible")) {
      return undefined;
    }
    return "user";
  }

  if (message.info.summary === true) return undefined;
  if (
    semantics &&
    (semantics.origin !== "agent_runtime" ||
      semantics.kind !== "assistant_response" ||
      semantics.uiVisibility !== "visible")
  ) {
    return undefined;
  }
  return "assistant";
}

function clampProjectionCharacterLimit(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return SESSION_HISTORY_SEARCH_SESSION_CHARACTER_LIMIT;
  }
  return Math.max(0, Math.min(SESSION_HISTORY_SEARCH_SESSION_CHARACTER_LIMIT, Math.floor(value)));
}

function countTokens(tokens: readonly string[]): ReadonlyMap<string, number> {
  const frequencies = new Map<string, number>();
  for (const token of tokens) {
    frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
  }
  return frequencies;
}

function buildQueryCenteredPreview(
  text: string,
  normalizedQuery: string,
  queryTokens: readonly string[],
  characterLimit: number,
): string {
  if (text.length <= characterLimit) return text;

  const normalizedText = text.normalize("NFKC").toLowerCase();
  const offsets = [
    ...(normalizedQuery ? [normalizedText.indexOf(normalizedQuery)] : []),
    ...queryTokens.map((token) => normalizedText.indexOf(token)),
  ].filter((offset) => offset >= 0);
  const firstMatch = offsets.length > 0 ? Math.min(...offsets) : 0;
  const start = Math.max(0, firstMatch - 200);
  const prefix = start > 0 ? "..." : "";
  const available = characterLimit - prefix.length;
  return `${prefix}${truncateText(text.slice(start), available)}`;
}

function clampPreviewCharacterLimit(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return SESSION_HISTORY_SEARCH_PREVIEW_CHARACTER_LIMIT;
  }
  return Math.max(1, Math.min(SESSION_HISTORY_SEARCH_PREVIEW_CHARACTER_LIMIT, Math.trunc(value)));
}
