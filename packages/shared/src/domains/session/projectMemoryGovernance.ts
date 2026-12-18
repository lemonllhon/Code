import type { ProjectMemoryRecallSummary } from "./projectMemoryRecallSummary.js";
export * from "./projectMemoryRecallSummary.js";

export interface ProjectMemoryRejectedEntry {
  id: string;
  text: string;
  normalized: string;
  workspaceKey: string;
  fileName?: string;
  createdAt: number;
}

export interface ProjectMemoryConsolidationOp {
  kind: "modified" | "created" | "retired";
  fileName: string;
  beforeHash: string | null;
  afterHash: string | null;
  beforeContent?: string;
  changeId?: string;
}

export interface ProjectMemoryConsolidationRecord {
  id: string;
  createdAt: number;
  summary?: string;
  operations: ProjectMemoryConsolidationOp[];
}

export interface ProjectMemoryGovernanceSnapshot {
  lockedFiles: string[];
  rejected: ProjectMemoryRejectedEntry[];
  lastConsolidation?: {
    id: string;
    createdAt: number;
    summary?: string;
    operationCount: number;
  };
  recall: ProjectMemoryRecallSummary;
}

export interface ProjectMemoryUndoConsolidationResult {
  undoneCount: number;
  skippedCount: number;
  skippedFiles: Array<{
    fileName: string;
    reason: "locked" | "modified_after_consolidation" | "missing_snapshot";
  }>;
}

export const MEMORY_PARAPHRASE_SIM_THRESHOLD = 0.6;
const MEMORY_PARAPHRASE_MIN_CHARS = 8;

const NEG_ZH = ["不", "没", "别", "勿", "未", "无", "非", "莫"] as const;
const NEG_EN = new Set([
  "no",
  "not",
  "never",
  "none",
  "without",
  "dont",
  "don't",
  "doesnt",
  "doesn't",
  "didnt",
  "didn't",
  "wont",
  "won't",
  "cant",
  "can't",
  "cannot",
  "shouldnt",
  "shouldn't",
  "mustnt",
  "mustn't",
  "avoid",
  "forbid",
  "prohibit",
]);

const OPPOSITE_SETS: readonly (readonly (readonly string[])[])[] = [
  [
    ["中文", "汉语", "chinese"],
    ["英文", "英语", "english"],
    ["日文", "日语", "japanese"],
    ["韩文", "韩语", "korean"],
  ],
  [["简体"], ["繁体"]],
  [
    ["开启", "打开", "启用", "允许", "enable", "enabled", "allow", "always"],
    ["关闭", "禁用", "禁止", "disable", "disabled", "forbid", "never"],
  ],
  [
    ["上传", "upload", "uploads"],
    ["下载", "download", "downloads"],
  ],
  [
    ["添加", "增加", "add"],
    ["删除", "移除", "remove", "delete"],
  ],
  [
    ["tabs", "tab", "制表符"],
    ["spaces", "space", "空格"],
  ],
  [
    ["前端", "frontend"],
    ["后端", "backend"],
  ],
  [
    ["浅色", "亮色", "light"],
    ["深色", "暗色", "dark"],
  ],
  [
    ["同步", "sync", "synchronous"],
    ["异步", "async", "asynchronous"],
  ],
  [["true"], ["false"]],
];

export function stripMemoryFrontmatter(markdown: string): string {
  const trimmed = markdown.trimStart();
  if (!trimmed.startsWith("---\n") && !trimmed.startsWith("---\r\n")) return markdown;
  const endMatch = /\r?\n---\r?\n/u.exec(trimmed.slice(3));
  if (!endMatch) return markdown;
  return trimmed.slice(3 + endMatch.index + endMatch[0].length);
}

export function hasFrontmatterLockedFlag(markdown: string): boolean {
  const trimmed = markdown.trimStart();
  if (!trimmed.startsWith("---\n") && !trimmed.startsWith("---\r\n")) return false;
  const endMatch = /\r?\n---(?:\r?\n|$)/u.exec(trimmed.slice(3));
  if (!endMatch) return false;
  const frontmatter = trimmed.slice(3, 3 + endMatch.index);
  return /^\s*locked\s*:\s*true\s*$/imu.test(frontmatter);
}

export function normalizeRejectedMemoryText(text: string): string {
  return stripMemoryFrontmatter(text)
    .replaceAll("\u2019", "'")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();
}

function bareContent(text: string): string {
  return [...normalizeRejectedMemoryText(text)].filter((ch) => /[\p{L}\p{N}]/u.test(ch)).join("");
}

function unicodeBigrams(text: string): Set<string> {
  const chars = [...text];
  const set = new Set<string>();
  for (let i = 0; i + 1 < chars.length; i += 1) {
    set.add(chars[i]! + chars[i + 1]!);
  }
  return set;
}

function jaccardSimilarity(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const gram of left) {
    if (right.has(gram)) shared += 1;
  }
  return shared / (left.size + right.size - shared);
}

interface PositionedLatinWord {
  word: string;
  index: number;
}

function extractLatinWords(lowerText: string): PositionedLatinWord[] {
  const out: PositionedLatinWord[] = [];
  const regex = /[a-z][a-z0-9']*/gu;
  for (const match of lowerText.matchAll(regex)) {
    out.push({ word: match[0], index: match.index ?? 0 });
  }
  return out;
}

function semanticGuardSignature(raw: string): string {
  const lower = normalizeRejectedMemoryText(raw);
  const latin = extractLatinWords(lower);

  let negCount = 0;
  for (const { word } of latin) {
    if (NEG_EN.has(word)) negCount += 1;
  }
  for (const zh of NEG_ZH) {
    let idx = 0;
    while ((idx = lower.indexOf(zh, idx)) >= 0) {
      negCount += 1;
      idx += zh.length;
    }
  }

  const numbers = lower.match(/\d+(?:\.\d+)?/gu) ?? [];

  const firstOccurrence = (token: string): number => {
    if (/^[a-z0-9']+$/u.test(token)) {
      const hit = latin.find((entry) => entry.word === token);
      return hit ? hit.index : -1;
    }
    return lower.indexOf(token);
  };

  const oppositeHits: Array<{ at: number; setIdx: number; classIdx: number }> = [];
  for (let setIdx = 0; setIdx < OPPOSITE_SETS.length; setIdx += 1) {
    const classes = OPPOSITE_SETS[setIdx]!;
    for (let classIdx = 0; classIdx < classes.length; classIdx += 1) {
      let best = -1;
      for (const word of classes[classIdx]!) {
        const at = firstOccurrence(word);
        if (at >= 0 && (best < 0 || at < best)) best = at;
      }
      if (best >= 0) oppositeHits.push({ at: best, setIdx, classIdx });
    }
  }
  oppositeHits.sort((a, b) => a.at - b.at || a.setIdx - b.setIdx || a.classIdx - b.classIdx);
  const oppKey = oppositeHits.map((h) => `${h.setIdx}:${h.classIdx}`).join(",");
  return `n=${negCount}|num=${numbers.join(",")}|opp=${oppKey}`;
}

function sameUniqueLatinOrder(leftRaw: string, rightRaw: string): boolean {
  const uniqueOrder = (raw: string): string[] => {
    const words = extractLatinWords(normalizeRejectedMemoryText(raw));
    const counts = new Map<string, number>();
    for (const { word } of words) counts.set(word, (counts.get(word) ?? 0) + 1);
    return words.filter((entry) => counts.get(entry.word) === 1).map((entry) => entry.word);
  };
  const left = uniqueOrder(leftRaw);
  const right = uniqueOrder(rightRaw);
  const rightSet = new Set(right);
  const leftCommon = left.filter((w) => rightSet.has(w));
  const leftSet = new Set(leftCommon);
  const rightCommon = right.filter((w) => leftSet.has(w));
  if (leftCommon.length !== rightCommon.length) return false;
  for (let i = 0; i < leftCommon.length; i += 1) {
    if (leftCommon[i] !== rightCommon[i]) return false;
  }
  return true;
}

/**
 * 判断候选记忆是否为已拒绝记忆的同义改写（防回弹拦截）。
 * 短文本要求规范化后精确一致；长文本使用 Unicode bigram Jaccard >= 0.6，
 * 并通过否定词计数、数字序列、有序反义词组与独立 ASCII 词序四重守卫避免误拦真正的反向纠正。
 */
export function isParaphraseOfRejected(
  candidateText: string,
  rejectedTexts: readonly string[],
): boolean {
  const normCandidate = normalizeRejectedMemoryText(candidateText);
  if (!normCandidate || rejectedTexts.length === 0) return false;
  const bareCandidate = bareContent(candidateText);
  const candidateBigrams =
    bareCandidate.length >= MEMORY_PARAPHRASE_MIN_CHARS ? unicodeBigrams(bareCandidate) : null;
  let candidateGuard: string | undefined;

  for (const rejected of rejectedTexts) {
    const normRejected = normalizeRejectedMemoryText(rejected);
    if (!normRejected) continue;
    if (normCandidate === normRejected) return true;
    if (!candidateBigrams) continue;
    const bareRejected = bareContent(rejected);
    if (bareRejected.length < MEMORY_PARAPHRASE_MIN_CHARS) continue;
    if (
      jaccardSimilarity(candidateBigrams, unicodeBigrams(bareRejected)) <
      MEMORY_PARAPHRASE_SIM_THRESHOLD
    ) {
      continue;
    }
    candidateGuard ??= semanticGuardSignature(candidateText);
    if (
      semanticGuardSignature(rejected) === candidateGuard &&
      sameUniqueLatinOrder(candidateText, rejected)
    ) {
      return true;
    }
  }
  return false;
}
