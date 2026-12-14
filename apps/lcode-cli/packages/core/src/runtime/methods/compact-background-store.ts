import { z } from "zod";
import { nativeCompactionWindowSchema, type NativeCompactionWindow } from "@lcode/contracts";
import type { Model, MessageId, TraceContext } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import {
  selectCompactEntries,
  getRuntimeEntriesToSummarize,
  resolveCompactInputBudgetTokens,
  resolveCompactMaxPreservedTokens,
} from "../helpers/index.js";
import { CompactTrigger } from "../deps.js";
import {
  backgroundAttempt,
  backgroundIdentity,
  backgroundPrefixDigest,
  backgroundScope,
  type ReadyCompact,
} from "./compact-background-context.js";

export const BACKGROUND_COMPACT_ENTRY = "runtime/background_compact";
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_AGE_MS = 24 * 60 * 60_000;
const count = z.number().finite().nonnegative().optional();
const usageSchema = z
  .object({
    inputTokens: count,
    outputTokens: count,
    totalTokens: count,
    cacheReadTokens: count,
    cacheWriteTokens: count,
    reasoningTokens: count,
    cacheReadTokensReported: z.boolean().optional(),
    cacheWriteTokensReported: z.boolean().optional(),
    serverToolUse: z
      .object({ webSearchRequests: count, webFetchRequests: count })
      .strict()
      .optional(),
  })
  .strict();
const schema = z
  .object({
    version: z.literal(1),
    scope: z.string().length(64),
    branch: z.number().int().nonnegative(),
    model: z.string().max(32_000),
    prefixCount: z.number().int().positive().max(100_000),
    prefixDigest: z.string().length(64),
    createdAt: z.number().finite(),
    threshold: z.number().positive(),
    lastMessageId: z.string().max(200).optional(),
    tailHead: z.string().max(200),
    result: z
      .object({
        text: z.string().min(1).max(512_000),
        finishReason: z.literal("stop"),
        usage: usageSchema,
        // contracts 与 core 的 Zod 主版本可能不同；通过公开校验器验证，不嵌套另一版本 schema。
        nativeWindow: z
          .custom<NativeCompactionWindow>(
            (value) => nativeCompactionWindowSchema.safeParse(value).success,
          )
          .optional(),
      })
      .strict(),
  })
  .strict();

export async function persistBackgroundCompact(
  runtime: AgentRuntimeInternal,
  model: Model,
  ready: ReadyCompact,
  signal: AbortSignal,
): Promise<boolean> {
  if (!runtime.sessionStore?.saveSessionEntry) return false;
  signal.throwIfAborted();
  const { context, summary } = ready;
  const record = schema.parse({
    version: 1,
    scope: backgroundScope(runtime),
    branch: runtime.branchGeneration,
    model:
      context.policyIdentity ?? backgroundIdentity(runtime, model, context.activeEntries).model,
    prefixCount: context.activeEntries.length,
    prefixDigest: backgroundPrefixDigest(context.activeEntries),
    createdAt: Date.now(),
    threshold: context.options.autoCompactThreshold,
    lastMessageId: ready.lastMessageId,
    tailHead: context.options.preservedTailHeadMessageId,
    result: {
      text: summary.result.text,
      finishReason: summary.result.finishReason,
      usage: summary.result.usage,
      ...(summary.result.nativeWindow ? { nativeWindow: summary.result.nativeWindow } : {}),
    },
  });
  if (Buffer.byteLength(JSON.stringify(record)) > MAX_BYTES)
    throw new Error("Background compact candidate exceeds persistence budget");
  signal.throwIfAborted();
  await runtime.sessionStore.saveSessionEntry({
    id: `${BACKGROUND_COMPACT_ENTRY}/${runtime.sessionId}`,
    sessionID: runtime.sessionId,
    type: BACKGROUND_COMPACT_ENTRY,
    touchSession: false,
    time: { created: record.createdAt, updated: record.createdAt },
    data: record,
  });
  return true;
}

export async function restoreBackgroundCompact(
  runtime: AgentRuntimeInternal,
  model: Model,
  entries: readonly RuntimeMessageEntry[],
  trace: TraceContext,
): Promise<ReadyCompact | undefined> {
  const rows = await runtime.sessionStore?.sessionEntries?.({
    sessionID: runtime.sessionId,
    type: BACKGROUND_COMPACT_ENTRY,
    limit: 1,
  });
  const row = rows?.[0];
  if (!row || row.sessionID !== runtime.sessionId || row.type !== BACKGROUND_COMPACT_ENTRY) return;
  // 原因：候选是已付费用量的派生结果，不能把未校验 entry 当作活动会话或跨分支摘要。
  const data = schema.safeParse(row.data);
  const reject = async (reason: string) => {
    runtime.logger?.info("Background compact restore skipped", {
      event: "compact.background.skipped",
      module: "core.runtime",
      reason,
    });
    // 根因：过期、超限、跨作用域或前缀已失效的 runtime/background_compact 记录此前永久滞留 SQLite，
    // 导致后续每次恢复与每轮结束都重复读取解析并打印 compact.background.skipped。
    // 修复依据：首次校验拒绝时即按 (sessionID, id) 尽力自愈删除陈旧条目。
    await runtime.sessionStore
      ?.deleteSessionEntry?.({ id: row.id, sessionID: runtime.sessionId })
      .catch(() => undefined);
    return undefined;
  };
  if (!data.success) return await reject("invalid_record");
  const record = data.data;
  if (
    Buffer.byteLength(JSON.stringify(record)) > MAX_BYTES ||
    Date.now() - record.createdAt > MAX_AGE_MS ||
    record.createdAt > Date.now() + 60_000
  )
    return await reject("expired_or_oversized");
  if (
    record.scope !== backgroundScope(runtime) ||
    record.branch !== runtime.branchGeneration ||
    record.prefixCount > entries.length ||
    record.model !== backgroundIdentity(runtime, model, entries).model
  )
    return await reject("scope_changed");
  const prefix = entries.slice(0, record.prefixCount);
  if (backgroundPrefixDigest(prefix) !== record.prefixDigest)
    return await reject("prefix_changed");
  const context = backgroundAttempt(runtime, model, prefix, trace, record.threshold);
  context.compactTimeline.startedAt = record.createdAt;
  context.options.preservedTailHeadMessageId = record.tailHead as MessageId;
  const selection = selectCompactEntries({
    entries: prefix,
    maxPreservedTokens: resolveCompactMaxPreservedTokens(resolveCompactInputBudgetTokens(model)),
    trigger: CompactTrigger.Auto,
    useMidConversationSystem: context.useMidConversationSystem,
  });
  return {
    context,
    lastMessageId: record.lastMessageId as MessageId | undefined,
    summary: {
      currentSelection: selection,
      entriesToSummarize: getRuntimeEntriesToSummarize(selection.entriesForSummary),
      preservedEntries: selection.preservedEntries,
      modelTraceContext: trace,
      result: record.result,
    },
  };
}
