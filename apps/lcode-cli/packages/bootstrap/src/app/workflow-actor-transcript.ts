import { isDeepStrictEqual } from "node:util";
// 转录边界、前缀复制与 Runtime 重开共享 messages 的可见顺序。消息数在修订链中保持不变。
import {
  createMessageId,
  createPartId,
  type MessageId,
  type PartId,
  type SessionId,
  type SessionStorePort,
} from "@lcode/contracts";
import { cloneMessageForFork, clonePartForFork } from "@lcode/core";
import { WorkflowError, type ActorSessionSeed } from "@lcode/dynamic-workflow";

export type ActorTranscriptStore = Pick<
  SessionStorePort,
  | "messages"
  | "saveMessage"
  | "savePart"
  | "countMessages"
  | "readMessagePrefix"
  | "commitTranscriptSeed"
  | "sessionEntries"
>;

export async function countActorTranscript(
  store: ActorTranscriptStore,
  sessionId: SessionId,
): Promise<number> {
  if (store.countMessages) return store.countMessages({ sessionID: sessionId });
  return (await store.messages({ sessionID: sessionId })).length;
}

const seedEntryType = "workflow/transcript_seed_v1";

export async function seedActorTranscript(input: {
  seed: ActorSessionSeed;
  store: ActorTranscriptStore;
  targetSessionId: SessionId;
}): Promise<number | undefined> {
  const { seed, store, targetSessionId } = input;
  if (
    !Number.isSafeInteger(seed.messageCount) ||
    seed.messageCount < 0 ||
    targetSessionId === seed.sourceSessionId
  )
    throw new WorkflowError("DriverError", "Invalid workflow transcript seed");
  if (!seed.messageCount) return undefined;
  const entryId = seedEntryType + "/" + targetSessionId;
  const receipt = (
    await store.sessionEntries?.({ sessionID: targetSessionId, type: seedEntryType })
  )?.find((entry) => entry.id === entryId);
  if (receipt) {
    const saved = receipt.data as Partial<ActorSessionSeed> | null;
    if (saved?.sourceSessionId !== seed.sourceSessionId || saved.messageCount !== seed.messageCount)
      throw new WorkflowError(
        "DriverError",
        "The existing transcript was seeded from a different boundary.",
      );
    return undefined;
  }
  const sessionID = seed.sourceSessionId as SessionId;
  const source = store.readMessagePrefix
    ? await store.readMessagePrefix({ sessionID, limit: seed.messageCount })
    : (await store.messages({ sessionID })).slice(0, seed.messageCount);
  if (source.length < seed.messageCount) {
    throw new WorkflowError(
      "DriverError",
      `Cannot seed the subagent transcript: source session ${sessionID} has only ${source.length} messages, but the boundary requires the first ${seed.messageCount}.`,
      { mismatch: { expected: String(seed.messageCount), got: String(source.length) } },
    );
  }
  // 轮尾能引用自身或后文；先分配全部 ID，再克隆任何消息或 part。
  const messageIds = new Map<MessageId, MessageId>();
  const partIds = new Map<PartId, PartId>();
  for (const [i, m] of source.entries()) {
    messageIds.set(m.info.id, seededMessageId(targetSessionId, i));
    for (const [j, part] of m.parts.entries()) {
      partIds.set(part.id, seededPartId(targetSessionId, i, j));
      if (part.type === "tool" && part.state.status === "completed") {
        for (const [k, attachment] of (part.state.attachments ?? []).entries()) {
          if (!partIds.has(attachment.id))
            partIds.set(
              attachment.id,
              createPartId(`${targetSessionId}-seed-${i}-${j}-attachment-${k}`),
            );
        }
      }
    }
  }
  const productTurnIdMap = new Map<string, string>(messageIds);
  const messages = source.map((m) => {
    const options = {
      forkedSessionId: targetSessionId,
      messageIdMap: messageIds,
      productTurnIdMap,
      nextMessageId: messageIds.get(m.info.id)!,
    };
    return {
      info: cloneMessageForFork(m.info, options),
      parts: m.parts.map((part) =>
        clonePartForFork(part, {
          ...options,
          partIdMap: partIds,
          nextPartId: partIds.get(part.id)!,
        }),
      ),
    };
  });
  if (store.commitTranscriptSeed) {
    const now = Date.now();
    await store.commitTranscriptSeed({
      messages,
      entry: {
        id: entryId,
        sessionID: targetSessionId,
        type: seedEntryType,
        time: { created: now, updated: now },
        data: { sourceSessionId: seed.sourceSessionId, messageCount: seed.messageCount },
      },
    });
  } else {
    // 老端口没有原子完成凭据。确定性 upsert 可补齐最后一个 part，且保留后续消息。
    const existing = await store.messages({ sessionID: targetSessionId });
    if (messages.every((m, i) => isDeepStrictEqual(m, existing[i]))) return undefined;
    for (const m of messages) {
      await store.saveMessage(m.info);
      for (const part of m.parts) await store.savePart(part);
    }
  }
  return seed.messageCount;
}

/**
 * 种子副本的 id：按 (目标会话, 前缀下标) 纯确定。
 *
 * 确定性买到的是**半截复制的可修复性**：复制到一半崩溃，重挂时既有行会被同一个 id upsert 回去，
 * 而不是在旁边再长出一份。会话 id 已经含 runId 与 actorRef，所以两个不同目标会话的副本天然不撞。
 */
function seededMessageId(targetSessionId: SessionId, index: number): MessageId {
  return createMessageId(`${targetSessionId}-seed-${index}`);
}

function seededPartId(targetSessionId: SessionId, index: number, partIndex: number): PartId {
  return createPartId(`${targetSessionId}-seed-${index}-${partIndex}`);
}
