import type { Model, ModelRequest, TraceContext } from "@lcode/contracts";
import { MessageHistoryImpl, type RuntimeMessageEntry } from "../../agent/message-history.js";
import { hydrateMessageHistoryFromSession } from "../../agent/session-history-hydrator.js";
import { countContextPrefixMessages } from "../deps.js";
import { selectPortableSessionTranscript } from "@lcode/contracts";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  assertTurnRequestBranch,
  isOutputTokenContinuationEntry,
  preserveCanonicalContextPrefix,
} from "./turn-output-token-continuation.js";

export function nativeModelScope(model: Model): string {
  return JSON.stringify([
    model.providerId,
    model.modelId,
    model.privacyScope,
    model.options,
    model.nativeCompactionCapability?.scopeKey,
  ]);
}

export function nativeContextFromEntries(
  entries: readonly (RuntimeMessageEntry | undefined)[],
): ModelRequest["nativeContext"] {
  for (const entry of entries)
    if (
      entry?.kind !== "attachment" &&
      entry?.metadata?.nativeWindow &&
      typeof entry.message.content === "string"
    )
      return { window: entry.metadata.nativeWindow, marker: entry.message.content };
  return undefined;
}

/** Portable recovery uses the existing durable originals, only when a native scope cannot be replayed. */
export async function ensureNativeContextCompatible(
  runtime: AgentRuntimeInternal,
  model: Model,
  traceContext: TraceContext,
  entries: readonly RuntimeMessageEntry[],
  forcePortable = false,
): Promise<readonly RuntimeMessageEntry[] | undefined> {
  const native = nativeContextFromEntries(entries);
  if (!native) return;
  if (
    !forcePortable &&
    model.compact &&
    model.nativeCompactionCapability?.status === "supported" &&
    model.nativeCompactionCapability.scopeKey === native.window.scopeKey &&
    model.modelId === native.window.modelId &&
    model.privacyScope === native.window.privacyScope
  )
    return;
  if (!runtime.sessionStore)
    throw new Error(
      "Native compacted history requires its original session store for portable recovery",
    );
  const branch = { branchGeneration: runtime.branchGeneration };
  const [records, session] = await Promise.all([
    runtime.sessionStore.messages({ sessionID: runtime.sessionId }),
    runtime.sessionStore.getSession(runtime.sessionId),
  ]);
  // 必须先裁掉 rewind 的丢弃分支，再移除原生投影边界；否则恢复原文会复活旧分支。
  const portable = selectPortableSessionTranscript(records, {
    branchCutAfterMessageId: session?.revert?.branchCutAfterMessageID,
    rewindCreatedMessageId: session?.revert?.createdMessageID,
    rewindKeptMessageIds: session?.revert?.keptMessageIDs,
    rewindTargetMessageId: session?.revert?.targetMessageID,
  });
  const restored = new MessageHistoryImpl();
  await hydrateMessageHistoryFromSession({
    history: restored,
    messages: portable,
    artifactStore: runtime.artifactStore,
  });
  assertTurnRequestBranch(runtime, branch);
  const prefixCount = countContextPrefixMessages(entries);
  const next = [...entries.slice(0, prefixCount), ...restored.borrowReadOnlyRuntimeEntries()];
  runtime.messageHistory.replaceMessages(
    preserveCanonicalContextPrefix(runtime.messageHistory.borrowReadOnlyRuntimeEntries(), next),
  );
  for (const state of runtime.workspaceReadStates.values()) state.clear();
  runtime.nativeCompactFallbackRequired = true;
  runtime.logger?.info("Native compacted context restored for portable continuation", {
    event: "compact.native.portable_restore",
    module: "core.runtime",
    traceId: traceContext.traceId,
  });
  // 续写属于当前轮次，从原文重建后只需接回最后一个待执行提示。
  const lastMessage = entries.findLast((entry) => entry.kind !== "attachment");
  return lastMessage && isOutputTokenContinuationEntry(lastMessage) ? [...next, lastMessage] : next;
}
