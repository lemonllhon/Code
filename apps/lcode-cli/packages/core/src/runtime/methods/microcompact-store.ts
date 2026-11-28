import {
  MAX_ARCHIVED_TOOL_RESULT_ID_CHARACTERS,
  READ_SESSION_CONTEXT_TOOL_NAME,
  selectActiveConversationBranch,
  type Model,
  type SessionEvent,
  type TraceContext,
} from "@lcode/contracts";
import { z } from "zod";
import { createRuntimeToolResultEntry } from "../../agent/message-history.js";
import {
  toolResultContentHash,
  type ArchivedToolResultIdentity,
} from "../../compact/tool-result-reference.js";
import { loadScopedSessionContextSnapshot } from "../../session-context/read-session-context-snapshot.js";
import { parseReadFileStateMetadata } from "../../tool/read-file-state-metadata.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { replaceArchiveEntries } from "../helpers/archive-projection.js";
import { restoreMicrocompactRuntimeEntries } from "../helpers/compact.js";
import type { TurnRequestState } from "./turn-loop-state.js";
import {
  assertTurnRequestBranch,
  filterOutputTokenContinuationEntries,
  preserveCanonicalContextPrefix,
} from "./turn-output-token-continuation.js";

const ENTRY_TYPE = "runtime/microcompact";
const boundary = z
  .object({
    version: z.literal(1),
    branch: z.number().int().nonnegative(),
    archived: z
      .array(
        z
          .object({
            toolCallId: z.string().min(1).max(MAX_ARCHIVED_TOOL_RESULT_ID_CHARACTERS),
            contentHash: z.string().regex(/^[a-f0-9]{64}$/u),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

export async function saveMicrocompactBoundary(
  runtime: AgentRuntimeInternal,
  event: SessionEvent,
  archived: ArchivedToolResultIdentity[],
): Promise<boolean> {
  const store = runtime.sessionStore;
  if (!store?.saveSessionEntry || !store.sessionEntries) return false;
  try {
    const data = boundary.parse({ version: 1, branch: runtime.branchGeneration, archived });
    const timestamp = event.timestamp.getTime();
    await store.saveSessionEntry({
      id: String(event.id),
      sessionID: runtime.sessionId,
      type: ENTRY_TYPE,
      touchSession: false,
      time: { created: timestamp, updated: timestamp },
      data,
    });
    return true;
  } catch {
    // 折叠是可选优化，未提交持久边界时继续携带原文。
    runtime.logger?.warn("Microcompact boundary persistence failed", {
      event: "compact.micro.persist_failed",
    });
    return false;
  }
}

export async function restoreStoredMicrocompact(
  runtime: AgentRuntimeInternal,
  model: Model,
): Promise<void> {
  try {
    const rows = await runtime.sessionStore?.sessionEntries?.({
      sessionID: runtime.sessionId,
      type: ENTRY_TYPE,
    });
    const batches = (rows ?? []).flatMap((row) => {
      const parsed = boundary.safeParse(row.data);
      return row.sessionID === runtime.sessionId &&
        parsed.success &&
        parsed.data.branch === runtime.branchGeneration
        ? [parsed.data.archived]
        : [];
    });
    const entries = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
    const next = restoreMicrocompactRuntimeEntries({
      entries,
      batches,
      applyArchives:
        model.properties.supportsToolCall &&
        runtime.getTools(model).some((tool) => tool.name === READ_SESSION_CONTEXT_TOOL_NAME),
      sessionId: runtime.sessionId,
      readFileState: runtime.readFileState,
      workspaceReadStates: runtime.workspaceReadStates,
    });
    if (next !== entries) runtime.messageHistory.replaceMessages(next);
  } catch {
    runtime.logger?.warn("Microcompact boundary restore failed", {
      event: "compact.micro.restore_failed",
    });
  }
}

export async function restoreArchiveOriginalsForTurn(
  runtime: AgentRuntimeInternal,
  state: TurnRequestState,
  trace: TraceContext,
  signal: AbortSignal,
): Promise<void> {
  const store = runtime.sessionStore;
  const wanted = new Map<string, Set<string>>();
  for (const entry of state.entries) {
    if (entry.kind === "attachment" || !entry.archivedToolResultHash || !entry.message.toolCallId)
      continue;
    const id = entry.message.toolCallId;
    let hashes = wanted.get(id);
    if (!hashes) wanted.set(id, (hashes = new Set()));
    hashes.add(entry.archivedToolResultHash);
  }
  if (!store || !wanted.size) return;
  assertTurnRequestBranch(runtime, state);
  let snapshot;
  try {
    snapshot = await loadScopedSessionContextSnapshot({
      sessionId: runtime.sessionId,
      sessionStore: store,
      workspace: {
        workspaceRoot: runtime.workspaceRoot,
        workspaceIdentity: runtime.config.workspaceIdentity,
      },
    });
  } catch {
    signal.throwIfAborted();
    assertTurnRequestBranch(runtime, state);
    runtime.logger?.warn("Archived originals unavailable for current route", {
      event: "compact.micro.originals_unavailable",
      traceId: trace.traceId,
    });
    // 请求投影会保留预览并说明无法取回，canonical 引用仍能用于后续请求。
    return;
  }
  signal.throwIfAborted();
  assertTurnRequestBranch(runtime, state);
  if (!snapshot || (snapshot.session.revert?.branchGeneration ?? 0) !== state.branchGeneration)
    return;
  const revert = snapshot.session.revert;
  const originals = new Map<string, ReturnType<typeof createRuntimeToolResultEntry>>();
  for (const message of selectActiveConversationBranch(snapshot.messages, {
    branchCutAfterMessageId: revert?.branchCutAfterMessageID,
    rewindCreatedMessageId: revert?.createdMessageID,
    rewindKeptMessageIds: revert?.keptMessageIDs,
    rewindTargetMessageId: revert?.targetMessageID,
  })) {
    if (message.info.semantics?.providerVisibility === "hidden") continue;
    for (const part of message.parts) {
      if (part.type !== "tool" || part.state.status !== "completed") continue;
      const hashes = wanted.get(part.callID);
      if (!hashes) continue;
      const hash = toolResultContentHash(part.state.output);
      if (!hashes.has(hash)) continue;
      originals.set(
        JSON.stringify([part.callID, hash]),
        createRuntimeToolResultEntry(part.callID, part.tool, part.state.output, false, {
          readFileState: parseReadFileStateMetadata(part.state.metadata),
        }),
      );
    }
  }
  if (!originals.size) return;
  const replacements = new Map<number, ReturnType<typeof createRuntimeToolResultEntry>>();
  for (const [index, entry] of state.entries.entries()) {
    if (entry.kind === "attachment" || !entry.archivedToolResultHash) continue;
    const original = originals.get(
      JSON.stringify([entry.message.toolCallId, entry.archivedToolResultHash]),
    );
    if (!original) continue;
    const { archivedToolResultHash, ...rest } = entry;
    replacements.set(index, {
      ...rest,
      restoredArchivedToolResultHash: archivedToolResultHash,
      readFile: original.readFile,
      message: { ...entry.message, content: original.message.content },
    });
  }
  const restored = replaceArchiveEntries(state.entries, replacements);
  if (restored === state.entries) return;
  state.entries = restored;
  runtime.messageHistory.replaceMessages(
    preserveCanonicalContextPrefix(
      runtime.messageHistory.borrowReadOnlyRuntimeEntries(),
      filterOutputTokenContinuationEntries(restored),
    ),
  );
}
