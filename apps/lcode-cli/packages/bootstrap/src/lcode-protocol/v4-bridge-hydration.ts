import type { V4GatewayHost } from "../lcode-protocol-v4/v4-gateway.js";

// v4 网关 binder。
// 定位：ConversationV4Gateway 是域无关的通道运行时，本文件把它绑到协议服务器上下文：
// - 帧出口 = context.notify（stdio NDJSON notification，与旧 session/event 同一条管道并存）；
// - 命令执行 = V4CommandExecutor（lcode-protocol-v4/commands/，原生直驱 core）；
//   20 命令全部原生，supports() 未命中（未知命令）→ notImplemented。
// - 过渡钩子（ensureModelReady / afterLegacyStateMutation / closeSession /
//   createSessionRecord / child record registration / resumePersistedSession）在此注入旧协议实现，随旧协议一同删除。
//
// 不做桥接：依赖方向只允许 旧目录 → v4 目录。
// 本文件在旧目录，import v4 executor 合法；v4 目录禁止反向 import 本目录任何模块。
import { type LCodeSessionContextUsage } from "@lcode/shared";

import { buildColdFileChangeSummariesTailFirst } from "../lcode-protocol-v4/deferred-file-change-summaries.js";

import {
  loadPersistedConversationMaterialization,
  mergeColdConversationEvents,
} from "../lcode-protocol-v4/cold-event-merge.js";

import type { SessionUsageSeed } from "../lcode-protocol-v4/product-projection.js";
import { contextTrendFromPersistedMessages } from "../lcode-protocol-v4/session-context-trend.js";

import { SessionEventType } from "@lcode/contracts";

import type {
  DynamicWorkflowRunProgressPayload,
  EventId,
  SessionEvent,
  SessionId,
  TraceId,
} from "@lcode/contracts";

import { HYDRATION_TRACE_ID } from "../lcode-protocol-v4/projection-state.js";

import { readSessionContextUsage } from "./server-operations.js";
import { loadHydrationSubagentsSeed } from "./subagent-hydration-seed.js";
import { selectionSideChatProjectionMessages } from "./selection-side-projection.js";
import {
  buildDeferredOlderHistory,
  tryLoadTailWindowColdMaterialization,
} from "./v4-bridge-tail-cold-read.js";

import type {
  LCodeProtocolAgentServerContext,
  LCodeProtocolSessionRecord,
} from "./server-types.js";

import { createProtocolLogger } from "./server-types.js";

import { cumulativeFromPersistedMessages } from "./session-usage-cumulative.js";

import type { MessageWithParts } from "@lcode/contracts";

import {
  resolveConversationEventSource,
  resolveConversationReader,
} from "./conversation-reader.js";
import { createPersistedWorkflowReadFacade } from "./persisted-workflow-read-facade.js";

export function sessionUsageSeedFromRuntimeContextUsage(
  contextUsage: LCodeSessionContextUsage | undefined,
  contextWindowOverride?: number,
  persistedMessages?: readonly MessageWithParts[],
  contextEvents?: readonly import("@lcode/contracts").SessionEvent[],
  contextSessionId?: string,
): SessionUsageSeed | null {
  const recoveredCumulative = persistedMessages
    ? cumulativeFromPersistedMessages(persistedMessages)
    : null;
  const contextTrend = persistedMessages
    ? contextTrendFromPersistedMessages(persistedMessages, contextEvents, contextSessionId)
    : undefined;
  if (!contextUsage || contextUsage.used <= 0) {
    return recoveredCumulative || contextTrend?.samples.length
      ? {
          ...(contextTrend ? { contextTrend } : {}),
          contextWindow: {
            usedTokens: 0,
            maxTokens: contextWindowOverride ?? null,
            autoCompactThresholdTokens: null,
          },
          ...(recoveredCumulative ? { cumulative: recoveredCumulative } : {}),
        }
      : null;
  }
  return {
    ...(contextTrend ? { contextTrend } : {}),
    contextWindow: {
      usedTokens: contextUsage.used,
      maxTokens: contextWindowOverride ?? null,
      autoCompactThresholdTokens: null,
      ...(contextUsage.cache ? { cache: contextUsage.cache } : {}),
      ...(contextUsage.breakdown ? { breakdown: contextUsage.breakdown } : {}),
    },
    ...(recoveredCumulative ? { cumulative: recoveredCumulative } : {}),
  };
}

/**
 * 冷物化时把本会话的 workflow run 从 journal 回放成 `DynamicWorkflowRunProgress` 会话事件。
 *
 *   - 只对**直接命中** record 的父会话补种：经 parentID 回落到父 record 的子会话（actor
 *     transcript）不补——journal 按父会话建键，子会话的投影不该长出父会话的 run；
 *   - 内存事件里已出现过的 runId 交给 CLI 排除（本进程跑过的 run 事件全在内存 store 里，
 *     进度事件不带 turnId、不受 turn-window 淘汰），暖物化因此零重复；
 *   - 回放失败只记日志、回空：观察面绝不让冷开失败。
 *
 * 事件 id / traceId 照 transcript hydration 的合成事件；sequenceNumber 由 cold merge 统一重排。
 */
async function replayDynamicWorkflowRunEvents(
  context: LCodeProtocolAgentServerContext,
  sessionId: string,
  record: LCodeProtocolSessionRecord | undefined,
  memoryEvents: readonly SessionEvent[],
): Promise<SessionEvent[]> {
  if (context.sessions.get(sessionId) !== record) return [];
  const replay = record
    ? record.app.replayDynamicWorkflowRuns
    : createPersistedWorkflowReadFacade(context, sessionId).replayDynamicWorkflowRuns;
  if (!replay) return [];
  const excludeRunIds = new Set<string>();
  for (const event of memoryEvents) {
    if (event.type !== SessionEventType.DynamicWorkflowRunProgress) continue;
    const runId = (event.payload as { runId?: unknown } | undefined)?.runId;
    if (typeof runId === "string") excludeRunIds.add(runId);
  }
  let payloads: DynamicWorkflowRunProgressPayload[];
  try {
    payloads = await replay({ excludeRunIds });
  } catch (error) {
    context.logger?.warn("v4 hydrate dynamic workflow replay failed", {
      error: error instanceof Error ? error.message : String(error),
      event: "lcode_protocol.v4.hydrate_workflow_replay_failed",
      module: "bootstrap.lcode_protocol",
      sessionId,
    });
    return [];
  }
  return payloads.map((payload, index) => ({
    id: `dwf-replay-${index + 1}` as EventId,
    sessionId: sessionId as SessionId,
    type: SessionEventType.DynamicWorkflowRunProgress,
    timestamp: new Date(0),
    traceId: HYDRATION_TRACE_ID as TraceId,
    sequenceNumber: 0,
    payload,
  }));
}

export function createV4HydrationHost(
  context: LCodeProtocolAgentServerContext,
  log: ReturnType<typeof createProtocolLogger>,
): Pick<V4GatewayHost, "loadPersistedEvents" | "loadSettledEventRange"> {
  return {
    loadSettledEventRange: async (sessionId, after, through) => {
      const { record } = await resolveConversationEventSource(context, sessionId);
      return (
        (await record?.eventStore.readSettledEventRange?.(
          sessionId as SessionId,
          after,
          through,
        )) ?? []
      );
    },
    // 冷订阅不再在 eventStore / transcript 之间 XOR。message/part
    // 是已完成正文权威，session_entry 只补 legacy goal，内存事件只补
    // 未持久 in-flight 和 queue/permission/control 等 ephemeral 状态。
    loadPersistedEvents: async (sessionId, persistedMessages, workspace) => {
      const loadStartedAt = performance.now();
      // 观察读取与执行 READY 分离；无 parent runtime 时仍读取同一持久源。
      const reader = await resolveConversationReader(context, sessionId, workspace);
      const { record, memoryEvents: liveEvents, sourceEventSeq } = reader;
      // workflow run 的冷回放：journal 回放出的进度
      // 事件前置到内存事件之前——cold merge 已把该类型归为 memory-only 权威（保序进 supplements），
      // 投影经同一个 reducer 归约，`workflowRuns` 因此在重启前后一致。
      const replayed = await replayDynamicWorkflowRunEvents(context, sessionId, record, liveEvents);
      const events = replayed.length === 0 ? liveEvents : [...replayed, ...liveEvents];
      const store = context.deps.sessionStore;
      const materializationStartedAt = performance.now();
      const tailMaterialized =
        !record && liveEvents.length === 0 && persistedMessages === undefined
          ? await tryLoadTailWindowColdMaterialization({
              memoryEvents: events,
              session: reader.stored,
              sessionId,
              store,
              workspaceEventsFromEntries: reader.workspaceEventsFromEntries,
            })
          : null;
      const source = tailMaterialized
        ? {
            goalVerificationEntries: tailMaterialized.goalVerificationEntries,
            memoryEvents: tailMaterialized.memoryEvents,
            ...(tailMaterialized.mutedMemoryFilenames
              ? { mutedMemoryFilenames: tailMaterialized.mutedMemoryFilenames }
              : {}),
            persistedMessages: tailMaterialized.persistedMessages,
            messages: tailMaterialized.metadataMessages,
            ...(tailMaterialized.sharedContextImport
              ? { sharedContextImport: tailMaterialized.sharedContextImport }
              : {}),
            target: tailMaterialized.target,
          }
        : await loadPersistedConversationMaterialization({
            workspaceEventsFromEntries: reader.workspaceEventsFromEntries,
            memoryEvents: events,
            persistedMessages,
            session: reader.stored,
            sessionId,
            ...(store
              ? {
                  store: {
                    messages: (input) => store.messages(input),
                    readTarget: (input) => store.readTarget(input),
                    ...(store.sessionEntries
                      ? {
                          sessionEntries: (input) => store.sessionEntries!(input),
                        }
                      : {}),
                  },
                }
              : {}),
          });
      const materializationMs = Math.max(
        0,
        Math.round(performance.now() - materializationStartedAt),
      );
      const isTailWindow = tailMaterialized?.isTailWindow === true;
      const projectionMessages = isTailWindow
        ? tailMaterialized.projectionMessages
        : selectionSideChatProjectionMessages(source.messages, reader.stored);
      const allActiveMessageIds = isTailWindow
        ? source.messages.map((message) => String(message.info.id))
        : projectionMessages.map((message) => String(message.info.id));
      const checkpointCount = source.memoryEvents.reduce(
        (count, event) => (event.type === SessionEventType.CheckpointCreated ? count + 1 : count),
        0,
      );
      // live ModelComplete.fileChanges 只存在于内存事件；cold merge 以持久
      // transcript 为正文权威时会压掉该事件，而 transcript 本身没有文件摘要字段。
      // workspace checkpoint + artifact 才是跨进程持久事实，这里对尾窗消息急切重建摘要，
      // 更早轮次仅登记存在性占位与单飞延迟加载器，避免延迟闭包持有完整 reader / memoryEvents。
      const readArtifact = reader.readArtifact;
      const fileChangesStartedAt = performance.now();
      const fileChanges = buildColdFileChangeSummariesTailFirst({
        events: source.memoryEvents,
        messageIds: allActiveMessageIds,
        readArtifact,
        onArtifactError: (messageId, error) =>
          context.logger?.warn("v4 cold file change artifact read failed", {
            error: error instanceof Error ? error.message : String(error),
            event: "lcode_protocol.v4.hydrate_file_changes_failed",
            messageId,
            module: "bootstrap.lcode_protocol",
            sessionId,
          }),
      }).then((result) => ({
        ...result,
        fileChangesMs: Math.max(0, Math.round(performance.now() - fileChangesStartedAt)),
      }));
      // 文件摘要只读取本次水位的不可变 artifact，不能阻塞独立的配置和 usage 读取。
      // 配置仍先于 usage 读取，按恢复/退避后的模型取容量。
      const runtimeSeedStartedAt = performance.now();
      const runtimeSeed = reader
        .configuration(source.messages, source.memoryEvents)
        .then(async (configuration) => ({
          configuration,
          contextUsage: await readSessionContextUsage(context, sessionId, source.messages),
          runtimeSeedMs: Math.max(0, Math.round(performance.now() - runtimeSeedStartedAt)),
        }));
      // 两支都在同一个 hydration lease 内收尾，失败也不能让下一次订阅接手时还有旧 artifact 读取。
      const [fileResult, runtimeResult] = await Promise.allSettled([fileChanges, runtimeSeed]);
      if (fileResult.status === "rejected") throw fileResult.reason;
      if (runtimeResult.status === "rejected") throw runtimeResult.reason;
      const {
        summaries: fileChangeSummariesByMessageId,
        deferredCheckpointsByMessageId,
        deferredHydrator: deferredFileChangeHydrator,
        fileChangesMs,
      } = fileResult.value;
      const { configuration, contextUsage, runtimeSeedMs } = runtimeResult.value;
      const contextWindow = configuration.contextWindow;
      const usageSeed = sessionUsageSeedFromRuntimeContextUsage(
        contextUsage,
        contextWindow,
        source.messages,
        source.memoryEvents,
        sessionId,
      );
      const mergeStartedAt = performance.now();
      const merged = mergeColdConversationEvents({
        contextWindow,
        fileChangeSummariesByMessageId,
        memoryEvents: source.memoryEvents,
        messages: projectionMessages,
        ...(source.mutedMemoryFilenames
          ? { mutedMemoryFilenames: source.mutedMemoryFilenames }
          : {}),
        sessionId,
        goalVerificationEntries: source.goalVerificationEntries,
        ...(Object.prototype.hasOwnProperty.call(source, "target")
          ? { target: source.target }
          : {}),
      });
      const mergeMs = Math.max(0, Math.round(performance.now() - mergeStartedAt));
      for (const diagnostic of merged.diagnostics) {
        const fields = {
          ...diagnostic,
          event: "lcode_protocol.v4.hydrate_three_source_merge",
          module: "bootstrap.lcode_protocol",
          sessionId,
        };
        if (
          diagnostic.code === "cold_merge.ambiguous_legacy_turn_preserved" ||
          diagnostic.code === "cold_merge.memory_boundary_preserved" ||
          diagnostic.code === "cold_merge.unclassified_event_preserved"
        ) {
          context.logger?.warn("v4 hydrate preserved ambiguous cold fact", fields);
        } else {
          log?.debug("v4 hydrate merged duplicate cold facts", fields);
        }
      }
      // transcript 可恢复 Agent row，却不能证明 child session 已经落库。
      // 这里在 gateway 的 raw-event buffer 补回前生成校验种子，既排除旧幽灵引用，
      // 又跳过已完成历史子会话的全量消息解码，避免拖慢长会话冷打开。
      const deferredOlderHistory = buildDeferredOlderHistory({
        contextWindow,
        fileChangeSummariesByMessageId,
        sessionId,
        store,
        tailMaterialized,
      });
      const subagents =
        !reader.stored && record?.persistence === "deferred"
          ? { revision: record.stateRevision, childSessionIds: [], running: [] }
          : await loadHydrationSubagentsSeed({
              context,
              includePersistedChildListing: isTailWindow,
              sessionId,
              parentSession: reader.stored,
              liveParent: context.sessions.get(sessionId),
              messages:
                reader.stored?.taskType === "selection_side_chat"
                  ? projectionMessages
                  : source.persistedMessages,
            });
      context.logger?.info("LCode Protocol v4 cold hydrate materialization phases", {
        checkpointCount,
        deferredFileChangeTurns: deferredCheckpointsByMessageId.size,
        deferredOlderMessages: tailMaterialized?.olderMessageInfos.length ?? 0,
        event: "lcode_protocol.v4.cold_hydrate_materialization",
        eventCount: merged.events.length,
        fileChangesMs,
        materializationMs,
        mergeMs,
        messageCount: projectionMessages.length,
        module: "bootstrap.lcode_protocol",
        runtimeSeedMs,
        sessionId,
        tailWindow: isTailWindow,
        totalMs: Math.max(0, Math.round(performance.now() - loadStartedAt)),
      });
      return {
        events: merged.events,
        configSeed: configuration.configSeed,
        // 与合成事件共用本次查询结果；不在后续回填阶段重新读取另一份容量。
        usageSeed,
        // gateway 旧字段名仍叫 synthesized；这里表示投影已由 durable
        // transcript 重物化，需替换 ingest 抢先建的 cold publisher。
        synthesized: merged.usedDurableTranscript,
        subagentsSeed: {
          revision: subagents.revision,
          childSessionIds: subagents.childSessionIds,
          running: subagents.running,
        },
        ...(source.sharedContextImport ? { sharedContextImport: source.sharedContextImport } : {}),
        sourceEventSeq,
        ...(tailMaterialized?.initialRowIdOffset
          ? { initialRowIdOffset: tailMaterialized.initialRowIdOffset }
          : {}),
        ...(tailMaterialized?.initialLastTurnModel
          ? { initialLastTurnModel: tailMaterialized.initialLastTurnModel }
          : {}),
        deferredFileChangeHydrator,
        deferredOlderHistory,
        loadTiming: {
          cliFileChangesMs: fileChangesMs,
          deferredFileChangeTurns: deferredCheckpointsByMessageId.size,
        },
      };
    },
  };
}
