import { MEMORY_RECALL_RESULT_LIMIT } from "./constants.js";
import { rankedMemoryExcerpt } from "./excerpt.js";
import { tokenizeMemoryRecallText } from "./tokenizer.js";
import { matchesTopicPhrase, productNameEvidence, recallSubject } from "./topic.js";
import type { IndexedMemoryDocument, RankedMemoryDocument } from "./types.js";

// 只消除问句虚词，不按项目、命令或业务词典决定主题。先去掉连续虚词，避免中文双字跨界造词。
const QUESTION_WORDS =
  /(?:现在|怎么|如何|一下|什么|可以|是否|之前|应该|这个|那个|我们|请问|需要|帮我|进行|并且|一个|给出|哪些|哪个|哪里)|\b(?:the|a|an|to|for|from|by|of|in|on|and|or|is|are|how|can|i|we|do|this|that|please|what|should|with)\b/giu;

/** 仅存本次请求的统计量。文件有多页时每个查询词仍只计一次，避免长文把自身关键词冲成公共词。 */
export class RecallRelevance {
  private readonly coverage = new Map<string, number>();
  private readonly mutedHashes = new Set<string>();
  private readonly names = new Set<string>();
  private readonly terms = new Set<string>();
  private readonly repeated = new Set<string>();
  private readonly clauses: Set<string>[];
  private readonly short: boolean;
  private readonly subject: ReturnType<typeof recallSubject>;
  private readonly product: ReturnType<typeof productNameEvidence>;
  private subjectInMetadata = false;
  private readonly excerpts = new WeakMap<IndexedMemoryDocument, string>();
  private files = 0;

  constructor(
    query: string,
    private readonly muted?: ReadonlySet<string>,
    recentUserQueries: readonly string[] = [],
  ) {
    const normalized = query.normalize("NFKC").replaceAll("\\", "/");
    // 大段粘贴的文本中也只线性遍历一次，避免在每个字符位置重试整段路径。
    for (const match of normalized.matchAll(/(?<![\p{L}\p{N}_./-])[\p{L}\p{N}_./-]+\.md\b/giu))
      this.names.add(match[0].replace(/^\.\//u, ""));
    const words = normalized
      .replace(QUESTION_WORDS, " ")
      .replace(/\.md\b/giu, " ")
      .trim();
    // 分词器把版本号拆成多个数字。正文主题足够明确时，偶然相同的页码不能算多个新话题。
    const withoutVersions = words.replace(/\bv?\d+(?:\.\d+)+\b/giu, " ").trim();
    const focus =
      withoutVersions !== words && tokenizeMemoryRecallText(withoutVersions).length >= 2
        ? withoutVersions
        : words;
    this.clauses = focus
      .split(/[,;!?。]|同时|另请|另外|以及|\balso\b/iu)
      .filter(Boolean)
      .map((clause) => new Set(tokenizeMemoryRecallText(clause)));
    for (const word of tokenizeMemoryRecallText(focus)) {
      if (this.terms.has(word)) this.repeated.add(word);
      this.terms.add(word);
    }
    this.short = this.terms.size <= 1 || /^[\p{Script=Latin}\p{N}_-]+$/u.test(focus);
    if (!this.short && !this.names.size) {
      this.subject = recallSubject(normalized, recentUserQueries);
      this.product = productNameEvidence(focus);
    }
  }

  observe(document: IndexedMemoryDocument, tokens: Iterable<string>) {
    this.files++;
    if (this.subject && document.metadataTokens.has(this.subject.term))
      this.subjectInMetadata = true;
    for (const token of tokens) {
      if (this.terms.has(token)) this.coverage.set(token, (this.coverage.get(token) ?? 0) + 1);
    }
    if (document.sourceHash && this.muted?.has(document.filename))
      this.mutedHashes.add(document.sourceHash);
  }

  isMuted(document: IndexedMemoryDocument) {
    return (
      this.muted?.has(document.filename) ||
      !!(document.sourceHash && this.mutedHashes.has(document.sourceHash))
    );
  }

  private mentioned(document: IndexedMemoryDocument) {
    return (
      this.names.has(document.filename) || this.names.has(document.filename.split("/").at(-1)!)
    );
  }

  private distinctive(token: string) {
    const count = this.coverage.get(token) ?? 0;
    return count < 2 || count * 2 < this.files;
  }

  private matches(entry: RankedMemoryDocument) {
    return new Set(
      [...(entry.matchedTerms ?? []), ...(entry.metadataMatches ?? [])].filter((term) =>
        this.terms.has(term),
      ),
    );
  }

  private relevant(entry: RankedMemoryDocument) {
    if (this.mentioned(entry.document) || !this.terms.size) return true;
    // 候选截断前就区分主主题和正文顺带提及。追问借用的标识不能单独构成一次命中。
    const subject = this.subject;
    const named =
      subject &&
      (entry.document.metadataTokens.has(subject.term) ||
        matchesTopicPhrase(subject.phrases, entry.document.description));
    if (
      subject &&
      !named &&
      (this.subjectInMetadata ||
        (subject.requireBody && !entry.document.termFrequencies.has(subject.term)))
    )
      return false;
    const matches = this.matches(entry);
    // 驼峰拆词会把一个产品名扩张成多项。仅在判断独立主题时扣除整组，保留合格候选间的相对排序。
    const product = this.product;
    let termCount = this.terms.size;
    if (product && (this.coverage.get(product.token) ?? 0) > 1) {
      for (const part of product.parts) matches.delete(part);
      termCount -= product.parts.size;
      // 四字主题只有三个双字词。单个共用词在大项目中也可能被判为稀有，需再核对文件主题。
      if (termCount === 3 && matches.size === 1) {
        const [only] = matches;
        if (only && (this.coverage.get(only) ?? 0) > 1 && !entry.document.metadataTokens.has(only))
          return false;
      }
    }
    if (!matches.size) return false;
    // 没有强候选时，相对分数会把偶然重合的一个词当作最佳答案。
    if (!this.short && termCount >= 4 && matches.size === 1) {
      const [only] = matches;
      return (
        !!only &&
        (/^\d{3,}$/u.test(only) ||
          (entry.document.metadataTokens.has(only) && this.coverage.get(only) === 1))
      );
    }
    return (
      this.short ||
      matches.size === termCount ||
      (named && matches.size >= 2) ||
      [...matches].some((term) => this.distinctive(term))
    );
  }

  /** 用反馈调权前的证据决定主题资格，避免单凭仓库名或行文套话占满四条。 */
  eligible(ranked: RankedMemoryDocument[]) {
    // 负反馈绑定来源与版本，必须先确定代表文件，再调权，避免旧端口选中无反馈的同内容副本。
    const candidates = this.select(ranked);
    if (this.short) return candidates;
    const evidence = candidates.map((entry) => {
      const matches = this.matches(entry);
      const emphasized = this.repeated.size
        ? [...matches].filter((term) => this.repeated.has(term)).length / this.repeated.size
        : 0;
      const all = new Set([...(entry.matchedTerms ?? []), ...(entry.metadataMatches ?? [])]);
      return {
        entry,
        matches,
        score: (entry.score * (1 + emphasized) * matches.size) / Math.max(1, all.size),
      };
    });
    let best: (typeof evidence)[number] | undefined;
    for (const item of evidence) {
      if (this.mentioned(item.entry.document) || this.isMuted(item.entry.document)) continue;
      if (!best || item.score > best.score) best = item;
    }
    if (!best) return candidates;
    const strongest = best;
    return evidence
      .filter(
        ({ entry, matches, score }) =>
          this.mentioned(entry.document) ||
          matches.size === this.terms.size ||
          // 中文全称与简称可能分别出现在不同来源，简称直接命中元数据且本轮还有独立证据时保留两者。
          (this.subject &&
            matches.size >= 2 &&
            matches.has(this.subject.term) &&
            entry.document.metadataTokens.has(this.subject.term)) ||
          score * 2 >= strongest.score ||
          (this.clauses.length > 1 &&
            this.clauses.some(
              (clause) =>
                [...clause].filter((term) => matches.has(term) && !strongest.matches.has(term))
                  .length >= 2,
            )),
      )
      .map(({ entry }) => entry);
  }

  prioritizeMentions(ranked: RankedMemoryDocument[]) {
    if (!this.names.size) return;
    ranked.sort((a, b) => Number(this.mentioned(b.document)) - Number(this.mentioned(a.document)));
  }

  select(ranked: RankedMemoryDocument[], limit?: number) {
    const seen = new Map<string, Set<string>>();
    const selected: RankedMemoryDocument[] = [];
    let muted = 0;
    // 同一版本中优先保留可解除屏蔽的来源；屏蔽后的补位不得再带回相同正文。
    this.prioritizeMentions(ranked);
    for (const entry of ranked) {
      const doc = entry.document;
      if (!this.relevant(entry)) continue;
      const blocked = this.isMuted(doc);
      if (blocked && !this.muted?.has(doc.filename)) continue;
      if (blocked && limit && muted >= MEMORY_RECALL_RESULT_LIMIT) continue;
      if (doc.sourceHash) {
        const excerpt = this.excerpts.get(doc) ?? rankedMemoryExcerpt(entry);
        this.excerpts.set(doc, excerpt);
        const key = JSON.stringify([
          doc.sourceHash,
          doc.type,
          doc.description,
          doc.validUntilMs,
          excerpt,
        ]);
        const sources = seen.get(key);
        const preserveSource =
          doc.type === "user" || doc.type === "feedback" || this.mentioned(doc);
        if (sources && (!preserveSource || sources.has(doc.filename))) continue;
        if (sources) sources.add(doc.filename);
        else seen.set(key, new Set([doc.filename]));
      }
      selected.push(entry);
      if (blocked) muted++;
      if (limit && selected.length >= limit) break;
    }
    return selected;
  }
}
