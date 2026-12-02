import type { SessionId } from "@lcode/contracts";
import { tokenizeMemoryRecallText } from "../memory/recall/tokenizer.js";

const EXPLICIT_SESSION_ID_PATTERN = /#?\b(sess_[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)*)\b/gu;
const HAN_CHAR_PATTERN = /\p{Script=Han}/u;
const LATIN_IDENTIFIER_PATTERN = /^[a-z0-9][a-z0-9_.-]*$/u;
const TECHNICAL_IDENTIFIER_PATTERN = /[_./-]|[0-9]/u;

/** 仅用于自动召回触发门控与查询信号提取；不影响原文精确短语匹配。 */
const ENGLISH_STOPWORDS = new Set([
  "a",
  "again",
  "all",
  "also",
  "am",
  "an",
  "analyze",
  "and",
  "any",
  "are",
  "as",
  "at",
  "be",
  "been",
  "but",
  "by",
  "can",
  "change",
  "check",
  "commit",
  "continue",
  "could",
  "did",
  "do",
  "does",
  "done",
  "fine",
  "fix",
  "for",
  "from",
  "get",
  "go",
  "good",
  "got",
  "great",
  "had",
  "has",
  "have",
  "help",
  "here",
  "how",
  "i",
  "if",
  "in",
  "is",
  "it",
  "its",
  "just",
  "look",
  "make",
  "me",
  "more",
  "my",
  "next",
  "nice",
  "no",
  "not",
  "now",
  "of",
  "off",
  "ok",
  "okay",
  "on",
  "only",
  "optimize",
  "or",
  "our",
  "out",
  "please",
  "proceed",
  "push",
  "run",
  "see",
  "set",
  "should",
  "so",
  "sure",
  "thank",
  "thanks",
  "that",
  "the",
  "there",
  "this",
  "to",
  "too",
  "try",
  "up",
  "update",
  "us",
  "use",
  "very",
  "was",
  "we",
  "well",
  "were",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "will",
  "with",
  "would",
  "yes",
  "you",
  "your",
]);

/** 常见中文口语虚词/短指令短语，先切分再提取二元组，避免跨词边界生成噪声词。 */
const CHINESE_FILLER_PHRASES = [
  "有什么",
  "怎么样",
  "为什么",
  "能不能",
  "可不可以",
  "帮我看下",
  "帮我看一下",
  "看一下",
  "看一眼",
  "再来一次",
  "有没有",
  "可以吗",
  "行不行",
  "好的",
  "继续",
  "可以",
  "什么",
  "这个",
  "那个",
  "一下",
  "没有",
  "怎么",
  "不是",
  "就是",
  "还是",
  "已经",
  "现在",
  "帮我",
  "收到",
  "谢谢",
  "明白",
  "确定",
  "开始",
  "完成",
  "应该",
  "需要",
  "如果",
  "因为",
  "所以",
  "然后",
  "或者",
  "以及",
  "一个",
  "一些",
  "我们",
  "你们",
  "他们",
  "这里",
  "那里",
  "看看",
  "看下",
  "觉得",
  "感觉",
  "知道",
  "一样",
  "这样",
  "那样",
  "时候",
  "地方",
  "方面",
  "东西",
  "事情",
  "再来",
  "重新",
  "直接",
  "全部",
  "所有",
  "进行",
  "处理",
  "优化",
  "全面",
  "分析",
  "检查",
  "修改",
  "修复",
  "实现",
  "调整",
  "改进",
  "之前",
  "上次",
  "刚才",
  "问题",
  "方案",
  "办法",
  "出发",
  "请问",
  "麻烦",
  "一下吧",
  "不行",
  "试试",
  "重跑",
] as const;

const CHINESE_FILLER_PHRASE_PATTERN = new RegExp(CHINESE_FILLER_PHRASES.join("|"), "gu");

/** 中文语法助词/代词/语气词，切分长句以保留实词片段（不切“上/下/中/一”等高频技术构词字）。 */
const CHINESE_PARTICLE_PATTERN =
  /[的了么吗呢吧啊呀哦嗯哈嘛呗是在有和与或也都就把被给让很太这那个些们我你他她它其可要会能不没还再又但而却并且请帮什怎哪啥挺蛮刚才只]/gu;

const CHINESE_DISCOURSE_BIGRAMS = new Set<string>(
  CHINESE_FILLER_PHRASES.filter((phrase) => phrase.length === 2),
);

export type AutoRecallSkipReason = "low_signal_query" | "explicit_reference_only";

export interface HistoryQueryAnalysis {
  /** 显式出现的会话 ID（兼容 `#sess_...` 与裸 `sess_...`）。 */
  explicitSessionIds: SessionId[];
  /** 去除显式会话 ID 后的查询文本。 */
  queryWithoutSessionIds: string;
  /** 过滤虚词与噪声后的有效词元（标识符优先、去重保序）。 */
  signalTokens: string[];
  /** 其中的拉丁/技术标识符词元。 */
  identifierTokens: string[];
  /** 其中的中文实词二元组。 */
  hanSignalTokens: string[];
  /** 自动历史召回是否满足触发门控。 */
  shouldAutoRecall: boolean;
  /** 未触发时的稳定原因码。 */
  skipReason?: AutoRecallSkipReason;
}

export function extractExplicitSessionIds(query: string): SessionId[] {
  const unique = new Set<string>();
  for (const match of query.matchAll(EXPLICIT_SESSION_ID_PATTERN)) {
    const id = match[1];
    if (id) unique.add(id);
  }
  return [...unique] as SessionId[];
}

export function stripExplicitSessionIds(query: string): string {
  return query.replace(EXPLICIT_SESSION_ID_PATTERN, " ").replace(/\s+/gu, " ").trim();
}

export function isTechnicalIdentifierToken(token: string): boolean {
  if (!LATIN_IDENTIFIER_PATTERN.test(token)) return false;
  if (token.length < 3) return false;
  if (ENGLISH_STOPWORDS.has(token)) return false;
  return token.length >= 4 && TECHNICAL_IDENTIFIER_PATTERN.test(token);
}

export function isSignalIdentifierToken(token: string): boolean {
  if (!LATIN_IDENTIFIER_PATTERN.test(token)) return false;
  if (token.length < 3) return false;
  return !ENGLISH_STOPWORDS.has(token);
}

export function analyzeHistoryQuery(query: string): HistoryQueryAnalysis {
  const explicitSessionIds = extractExplicitSessionIds(query);
  const queryWithoutSessionIds = stripExplicitSessionIds(query);
  const cleanedForChinese = queryWithoutSessionIds
    .normalize("NFKC")
    .replace(CHINESE_FILLER_PHRASE_PATTERN, " ")
    .replace(CHINESE_PARTICLE_PATTERN, " ");

  const rawTokens = [...new Set(tokenizeMemoryRecallText(queryWithoutSessionIds))];
  const identifierTokens: string[] = [];
  for (const token of rawTokens) {
    if (isSignalIdentifierToken(token)) {
      identifierTokens.push(token);
    }
  }

  const hanSignalTokens: string[] = [];
  const seenHan = new Set<string>();
  for (const token of tokenizeMemoryRecallText(cleanedForChinese)) {
    if (!HAN_CHAR_PATTERN.test(token)) continue;
    if (token.length < 2 || CHINESE_DISCOURSE_BIGRAMS.has(token)) continue;
    if (seenHan.has(token)) continue;
    seenHan.add(token);
    hanSignalTokens.push(token);
  }

  // 技术标识符区分度最高，优先排在前面，避免超过 discovery term 上限时被口语词挤掉。
  const sortedIdentifiers = [...identifierTokens].sort((left, right) => {
    const techDiff =
      Number(isTechnicalIdentifierToken(right)) - Number(isTechnicalIdentifierToken(left));
    if (techDiff !== 0) return techDiff;
    return right.length - left.length;
  });
  const signalTokens = [...new Set([...sortedIdentifiers, ...hanSignalTokens])];

  const shouldAutoRecall = sortedIdentifiers.length >= 1 || hanSignalTokens.length >= 2;
  const skipReason: AutoRecallSkipReason | undefined = shouldAutoRecall
    ? undefined
    : explicitSessionIds.length > 0
      ? "explicit_reference_only"
      : "low_signal_query";

  return {
    explicitSessionIds,
    queryWithoutSessionIds,
    signalTokens,
    identifierTokens: sortedIdentifiers,
    hanSignalTokens,
    shouldAutoRecall,
    ...(skipReason ? { skipReason } : {}),
  };
}

/** 构造用于存储发现阶段的高信噪比查询词，必要时回退到原始分词以兼容显式工具查询。 */
export function selectDiscoveryQueryTerms(
  query: string,
  limit: number,
  maxTermCharacters: number,
): string[] {
  const analysis = analyzeHistoryQuery(query);
  const preferred =
    analysis.signalTokens.length > 0
      ? analysis.signalTokens
      : [...new Set(tokenizeMemoryRecallText(query))];
  return preferred
    .slice(0, Math.max(0, limit))
    .map((term) => term.slice(0, Math.max(1, maxTermCharacters)))
    .filter(Boolean);
}
