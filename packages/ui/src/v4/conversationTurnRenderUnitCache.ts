import type { ConversationRow, SessionPhase, TurnHeaderRow } from "@lcode/shared/lcode-protocol-v4";
import type { ConversationTurnRenderUnit } from "@/v4/conversationTurnRenderUnits.js";

export interface DraftTurnCacheKey {
  readonly turnId: string;
  readonly header?: TurnHeaderRow;
  readonly orderedRows: readonly ConversationRow[];
}

interface CachedTurnRenderUnitEntry {
  readonly header?: TurnHeaderRow;
  readonly orderedRows: readonly ConversationRow[];
  readonly isLastDraft: boolean;
  readonly sessionPhase: SessionPhase | undefined;
  readonly unit: ConversationTurnRenderUnit;
  readonly kept: boolean;
}

function sameRowReferences(
  previous: readonly ConversationRow[],
  next: readonly ConversationRow[],
): boolean {
  if (previous.length !== next.length) return false;
  for (let index = 0; index < previous.length; index += 1) {
    if (previous[index] !== next[index]) return false;
  }
  return true;
}

/**
 * 按 turnId 复用的 render-unit 结构共享缓存（仅归单个 Timeline 实例所有）。
 *
 * 修复依据：流式 delta（每秒数十次）和运行中每秒一次的 liveNowMs 计时器都会重新调用
 * buildConversationTurnRenderUnits(rows)。已完成的历史轮次不依赖 liveNowMs，且其行引用
 * 完全不变；缓存这些稳定轮次的产出可保持 React.memo 命中，避免每次 tick 重建整段历史。
 */
export class ConversationTurnRenderUnitCache {
  private entries = new Map<string, CachedTurnRenderUnitEntry>();
  readonly scope: string | undefined;

  constructor(scope?: string) {
    this.scope = scope;
  }

  clear(): void {
    this.entries.clear();
  }

  materialize<TDraft extends DraftTurnCacheKey>(
    drafts: readonly TDraft[],
    sessionPhase: SessionPhase | undefined,
    materializeDraft: (draft: TDraft, index: number, total: number) => ConversationTurnRenderUnit,
    shouldKeep: (unit: ConversationTurnRenderUnit) => boolean,
  ): ConversationTurnRenderUnit[] {
    const nextEntries = new Map<string, CachedTurnRenderUnitEntry>();
    const keptUnits: ConversationTurnRenderUnit[] = [];
    const total = drafts.length;

    for (let index = 0; index < total; index += 1) {
      const draft = drafts[index]!;
      const isLastDraft = index === total - 1;
      const cached = this.entries.get(draft.turnId);
      let entry: CachedTurnRenderUnitEntry;

      if (
        cached &&
        !cached.unit.isRunning &&
        cached.header === draft.header &&
        cached.isLastDraft === isLastDraft &&
        (draft.header !== undefined || cached.sessionPhase === sessionPhase) &&
        sameRowReferences(cached.orderedRows, draft.orderedRows)
      ) {
        entry = cached;
      } else {
        const unit = materializeDraft(draft, index, total);
        entry = {
          header: draft.header,
          orderedRows: draft.orderedRows,
          isLastDraft,
          sessionPhase,
          unit,
          kept: shouldKeep(unit),
        };
      }

      nextEntries.set(draft.turnId, entry);
      if (entry.kept) keptUnits.push(entry.unit);
    }

    // 以本轮可见 turn 集合整体替换缓存，自动淘汰滑出窗口或被裁剪的旧 turnId。
    this.entries = nextEntries;
    return keptUnits;
  }
}
