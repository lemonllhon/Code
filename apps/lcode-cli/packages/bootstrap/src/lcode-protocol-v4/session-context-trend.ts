import {
  contextPolicyObservationSchema,
  executionPolicyObservationSchema,
} from "@lcode/shared/provider-execution-policy";
import {
  microcompactBoundaryPayloadSchema,
  SessionEventType,
  type SessionEvent,
  type MessageWithParts,
} from "@lcode/contracts";
import { getModelUsageContextTokens } from "@lcode/contracts";
import {
  mergeContextTrend,
  type ContextTrend,
  type ContextTrendSample,
} from "@lcode/shared/lcode-protocol-v4";

function nonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** message/part 是冷恢复权威；事件仓库与当前 registry 都不能补造历史窗口。 */
export function contextTrendFromPersistedMessages(
  messages: readonly MessageWithParts[],
  events: readonly SessionEvent[] = [],
  sessionId?: string,
): ContextTrend {
  const samples: ContextTrendSample[] = [];
  for (const message of messages) {
    const info = message.info;
    if (info.metadata?.forkOrigin) continue;
    if (
      info.role === "assistant" &&
      !info.summary &&
      (info.time.completed !== undefined || info.finish)
    ) {
      const usedTokens = getModelUsageContextTokens({
        inputTokens: info.tokens.input,
        outputTokens: info.tokens.output,
        totalTokens: info.tokens.total,
        cacheReadTokens: info.tokens.cache.read,
        cacheWriteTokens: info.tokens.cache.write,
      });
      if (usedTokens !== undefined) {
        const capacity = nonNegative(info.metadata?.contextWindowTokens);
        samples.push({
          id: `request:${info.id}`,
          timestamp: info.time.completed ?? info.time.created,
          kind: "request",
          tokenSource: "provider_usage",
          usedTokens,
          ...(contextPolicyObservationSchema.safeParse(info.metadata?.contextPolicy).success
            ? { contextPolicy: contextPolicyObservationSchema.parse(info.metadata?.contextPolicy) }
            : {}),
          ...(executionPolicyObservationSchema.safeParse(info.metadata?.privacy).success
            ? { privacy: executionPolicyObservationSchema.parse(info.metadata?.privacy) }
            : {}),
          maxTokens: capacity && capacity > 0 ? capacity : null,
          ...(info.providerId ? { providerId: String(info.providerId) } : {}),
          ...(info.modelId ? { modelId: String(info.modelId) } : {}),
          ...(info.anchor?.turnId ? { turnId: String(info.anchor.turnId) } : {}),
        });
      }
    }
    for (const part of message.parts) {
      const timeline =
        part.type === "timeline" &&
        part.timelineType === "context_compaction" &&
        part.status === "completed"
          ? part
          : undefined;
      const boundary = part.type === "compaction" ? part.compactBoundary : undefined;
      const usedTokens = nonNegative(
        timeline?.truePostCompactTokenCount ??
          timeline?.postCompactTokenCount ??
          boundary?.truePostCompactTokenCount ??
          boundary?.postCompactTokenCount,
      );
      if (usedTokens === undefined || (!timeline && !boundary)) continue;
      const operationId =
        timeline?.operationId ??
        (part.type === "compaction" ? part.operationId : undefined) ??
        boundary?.boundaryId;
      if (!operationId) continue;
      const before = nonNegative(timeline?.preCompactTokenCount ?? boundary?.preCompactTokenCount);
      samples.push({
        id: `compact:${operationId}`,
        timestamp: timeline?.time?.end ?? info.time.created,
        kind: "compact",
        ...(timeline?.compressionMethod || boundary?.compressionMethod
          ? { compressionMethod: timeline?.compressionMethod ?? boundary?.compressionMethod }
          : boundary?.nativeWindow
            ? { compressionMethod: "native" as const }
            : {}),
        tokenSource: "estimate",
        usedTokens,
        maxTokens: null,
        ...(before !== undefined ? { tokensBefore: before } : {}),
        ...(info.anchor?.turnId ? { turnId: String(info.anchor.turnId) } : {}),
      });
    }
  }
  const ownSession = sessionId ?? messages.find((m) => m.info.sessionID)?.info.sessionID;
  const activeTurns = new Set(
    messages
      .filter((m) => !m.info.metadata?.forkOrigin)
      .flatMap((m) => (m.info.anchor?.turnId ? [String(m.info.anchor.turnId)] : [])),
  );
  for (const event of events) {
    if (
      event.type !== SessionEventType.MicrocompactBoundary ||
      String(event.sessionId) !== ownSession ||
      !event.turnId ||
      !activeTurns.has(String(event.turnId))
    )
      continue;
    const parsed = microcompactBoundaryPayloadSchema.safeParse(event.payload);
    if (!parsed.success) continue;
    samples.push({
      id: `micro:${event.id}`,
      timestamp: event.timestamp.getTime(),
      kind: "compact",
      compressionMethod: "tool-results",
      tokenSource: "estimate",
      usedTokens: parsed.data.postMicrocompactTokenCount,
      tokensBefore: parsed.data.preMicrocompactTokenCount,
      maxTokens: null,
      turnId: String(event.turnId),
    });
  }
  return mergeContextTrend(undefined, samples);
}
