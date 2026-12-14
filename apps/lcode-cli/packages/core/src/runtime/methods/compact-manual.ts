import {
  CompactPhase,
  CompactReason,
  SessionEventType,
  createModelUsageSummaryFromEvents,
  runWithContextAsync,
  traceContextToLogContext,
} from "../deps.js";
import type { SessionEvent, TraceContext, TurnId } from "../deps.js";
import { throwIfTurnAborted } from "../helpers/index.js";
import type { TurnResult } from "../types.js";
import type { Model } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { recordTurnUsageFact } from "./usage-observability.js";
import { clearLiveTurnOverlays } from "./turn-live-overlay-cache.js";
import { failSubcommandTurn } from "./turn-outcomes.js";

export async function executeManualCompact(
  this: AgentRuntimeInternal,
  input: string,
  customInstructions: string | undefined,
  turnId: TurnId,
  turnTraceContext: TraceContext,
  abortSignal?: AbortSignal,
  inputId?: string,
  model?: Model,
  onOutcomeRecorded?: () => void,
): Promise<TurnResult> {
  const events: SessionEvent[] = [];
  const startedAt = Date.now();
  const activeTurn = this.beginActiveTurn(turnId, turnTraceContext, "compact", false);
  return runWithContextAsync(turnTraceContext, async () => {
    this.logger?.info("Compact started", {
      ...traceContextToLogContext(turnTraceContext),
      event: "compact.started",
      inputLength: input.length,
      module: "core.runtime",
      status: "started",
    });

    // 原因：ensureSessionPersisted / TurnStarted 落库失败此前位于 try 之外，会直接逃逸且不写 TurnError；
    // 修复依据：纳入子命令统一 try/catch，并在终态事件写入成功后回调 onOutcomeRecorded。
    try {
      await this.ensureSessionPersisted(input, turnTraceContext);

      const turnStartedEvent = this.createEvent(
        SessionEventType.TurnStarted,
        {
          turnNumber: this.turnNumber,
          input,
          inputId,
          // 手动 /compact 是维护命令，不是用户真实 query。
          // 事件仍保留 raw input 便于恢复/排查，但 v4 投影不能把它渲染成 user bubble。
          inputVisibility: "model-only",
        },
        turnTraceContext,
      );
      await this.appendEvent(turnStartedEvent, turnTraceContext);
      events.push(turnStartedEvent);
      throwIfTurnAborted(abortSignal);
      const compactResult = await this.compactActiveConversation(
        customInstructions,
        turnTraceContext,
        events,
        {
          abortSignal,
          compactReason: CompactReason.UserRequested,
          phase: CompactPhase.StandaloneTurn,
          ...(inputId ? { sourceCommandId: inputId } : {}),
          ...(model ? { model } : {}),
        },
      );
      throwIfTurnAborted(abortSignal);
      clearLiveTurnOverlays(this);

      const turnUsage = createModelUsageSummaryFromEvents(events);
      const completeEvent = this.createEvent(
        SessionEventType.TurnComplete,
        {
          response: compactResult.displayText,
          tokenCount: compactResult.tokenCount,
          usage: turnUsage,
          toolCallCount: 0,
          historyRoundCount: 1,
          duration: Date.now() - startedAt,
          resultType: "success",
          cacheStats: this.messageHistory.getCacheStats(),
          inputId,
        },
        turnTraceContext,
      );
      await this.appendEvent(completeEvent, turnTraceContext);
      events.push(completeEvent);
      await recordTurnUsageFact(this, {
        completedAt: Date.now(),
        events,
        startedAt,
        status: "completed",
        traceContext: turnTraceContext,
        turnId,
      });

      this.turnNumber++;
      const projection = await this.rebuildProjection();
      this.logger?.info("Compact completed", {
        ...traceContextToLogContext(turnTraceContext),
        durationMs: Date.now() - startedAt,
        event: "compact.completed",
        module: "core.runtime",
        status: "completed",
      });

      return {
        response: compactResult.displayText,
        turnId,
        traceId: turnTraceContext.traceId,
        usage: turnUsage,
        events,
        projection,
      };
    } catch (error) {
      return await failSubcommandTurn(this, error, {
        abortSignal,
        activeTurn,
        events,
        fallbackMessage: "Compact failed",
        inputId,
        logEvent: "compact.failed",
        logLabel: "Compact",
        onOutcomeRecorded,
        pauseEvenWhenQueueEmptyOnCancel: true,
        startedAt,
        turnId,
        turnPhase: "compact",
        turnTraceContext,
      });
    }
  }).finally(() => {
    this.finishActiveTurn(activeTurn);
  });
}
