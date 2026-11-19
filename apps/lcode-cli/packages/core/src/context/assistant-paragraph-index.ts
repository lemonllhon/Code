import { diffChars } from "diff";

export const ASSISTANT_PARAGRAPH_LIMITS = Object.freeze({
  minimumCharacters: 120,
  maximumCharacters: 4_000,
  dictionaryEntries: 128,
  candidates: 8,
  edgeCharacters: 64,
  minimumSharedEdge: 4,
  comparisons: 256,
  editCharacters: 96,
  maximumChangedRatio: 0.12,
  minimumSavings: 64,
});

export interface AssistantParagraphEdit {
  /** UTF-16 offset in the retained original, before any edits. */
  at: number;
  delete: string;
  insert: string;
}

export interface AssistantHistoryDiagnostics {
  attributedMessageCount: number;
  foldedParagraphCount: number;
  deltaParagraphCount: number;
  savedCharacters: number;
  budgetSkippedCount: number;
}

/** 只存单次请求内首份原文；引用不入库，也不能作为新的原文形成引用链。 */
export class AssistantParagraphIndex {
  readonly diagnostics: AssistantHistoryDiagnostics = {
    attributedMessageCount: 0,
    foldedParagraphCount: 0,
    deltaParagraphCount: 0,
    savedCharacters: 0,
    budgetSkippedCount: 0,
  };
  private readonly originals = new Map<string, string>();
  private readonly references = new Set<string>();
  private comparisons = 0;

  project(text: string, source: string): string {
    const limits = ASSISTANT_PARAGRAPH_LIMITS;
    if (text.length < limits.minimumCharacters || text.length > limits.maximumCharacters)
      return text;
    const exact = this.originals.get(text);
    if (exact !== undefined) {
      this.references.add(exact);
      this.diagnostics.foldedParagraphCount++;
      return this.recordSavings(text, `[Prior assistant paragraph #${exact}; exact repeat.]`);
    }
    // 工具循环会追加独特结论，候选不能只看最近几段；有界首尾匹配定位后，再做严格无损差异。
    const candidates = [...this.originals.entries()]
      .map(([original, reference]) => ({ original, reference, score: sharedEdges(original, text) }))
      .filter(
        ({ original, score }) =>
          score >= limits.minimumSharedEdge &&
          Math.abs(original.length - text.length) <= limits.editCharacters,
      )
      .sort((a, b) => b.score - a.score)
      .slice(0, limits.candidates);
    for (const { original, reference } of candidates) {
      if (this.comparisons >= limits.comparisons) {
        this.diagnostics.budgetSkippedCount++;
        break;
      }
      this.comparisons++;
      const changes = diffChars(original, text, { maxEditLength: limits.editCharacters });
      if (!changes) continue;
      const editedCharacters = changes.reduce(
        (sum, change) => sum + (change.added || change.removed ? change.value.length : 0),
        0,
      );
      if (editedCharacters / Math.max(original.length, text.length) > limits.maximumChangedRatio)
        continue;
      let offset = 0;
      let pending: AssistantParagraphEdit | undefined;
      const edits: AssistantParagraphEdit[] = [];
      for (const change of changes) {
        if (!change.added && !change.removed) {
          if (pending) edits.push(pending);
          pending = undefined;
          offset += change.value.length;
          continue;
        }
        pending ??= { at: offset, delete: "", insert: "" };
        if (change.removed) {
          pending.delete += change.value;
          offset += change.value.length;
        } else pending.insert += change.value;
      }
      if (pending) edits.push(pending);
      // 中文依据：按相似度直接删除会吞掉否定词或新结论；差异引用必须保留每次逐字编辑。
      const projected = `[Prior assistant paragraph #${reference}; apply literal edits at original UTF-16 offsets: ${JSON.stringify(edits)}]`;
      if (text.length - projected.length < limits.minimumSavings) continue;
      this.diagnostics.deltaParagraphCount++;
      this.references.add(reference);
      return this.recordSavings(text, projected);
    }
    if (this.originals.size < limits.dictionaryEntries) this.originals.set(text, source);
    else this.diagnostics.budgetSkippedCount++;
    return text;
  }

  retainReferencedOriginal(text: string, source: string): string {
    if (!this.references.has(source)) return text;
    // compact 会剥离 reasoning、展开 toolCalls；显式锚点随原文保留，不依赖转换后的块位置猜测。
    const anchor = `[Retained assistant paragraph #${source}]\n`;
    this.diagnostics.savedCharacters -= anchor.length;
    return anchor + text;
  }

  private recordSavings(original: string, projected: string): string {
    this.diagnostics.savedCharacters += original.length - projected.length;
    return projected;
  }
}

function sharedEdges(first: string, second: string): number {
  const limit = Math.min(first.length, second.length, ASSISTANT_PARAGRAPH_LIMITS.edgeCharacters);
  let prefix = 0;
  let suffix = 0;
  while (prefix < limit && first[prefix] === second[prefix]) prefix++;
  while (suffix < limit && first[first.length - suffix - 1] === second[second.length - suffix - 1])
    suffix++;
  return prefix + suffix;
}
