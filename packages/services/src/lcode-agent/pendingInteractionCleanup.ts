import type { LCodeSessionEvent } from "@lcode/shared";
import type { ConversationTopicWireCandidate } from "@lcode/shared/lcode-protocol-v4";
import type { LCodeAgentSessionTarget, LCodeAgentWorkspaceTarget } from "./lcodeAgent.js";

const CONVERSATION_TOPIC_PREFIX = "conversation/";

export interface PendingInteractionEntry<TClient> {
  client: TClient;
}

interface PendingInteractionCleanupDeps<TClient> {
  pendingPermissions: Map<string, PendingInteractionEntry<TClient>>;
  pendingUserInputs: Map<string, PendingInteractionEntry<TClient>>;
  sessionKey: (target: LCodeAgentSessionTarget) => string;
}

/**
 * 原因：Host 侧 `pendingPermissions` / `pendingUserInputs` 只承担 legacy 反向 RPC 重广播去重，
 * 唯一阻塞交互事实源仍在 CLI 的 `ProductProjection.pendingInteractions`。v4 交互改由命令通道应答后，
 * 原有去重表只在 client 断开时清空，导致长会话中条目持续累积。这里统一持有键构造与结算清理逻辑，
 * 基于投影帧、legacy 结算事件与已接受的 resolveInteraction 回执收口已结算条目。
 */
export function createPendingInteractionCleanup<TClient>(
  deps: PendingInteractionCleanupDeps<TClient>,
) {
  function key(target: LCodeAgentSessionTarget & { requestId: string }): string {
    return `${deps.sessionKey(target)}\u0000${target.requestId}`;
  }

  function clearRequest(target: LCodeAgentSessionTarget, requestId: string): void {
    const entryKey = key({ ...target, requestId });
    deps.pendingPermissions.delete(entryKey);
    deps.pendingUserInputs.delete(entryKey);
  }

  return {
    key,

    clearClient(client: TClient): void {
      for (const map of [deps.pendingPermissions, deps.pendingUserInputs]) {
        for (const [entryKey, pending] of map) {
          if (pending.client === client) map.delete(entryKey);
        }
      }
    },

    clearSession(target: LCodeAgentSessionTarget): void {
      const prefix = `${deps.sessionKey(target)}\u0000`;
      for (const map of [deps.pendingPermissions, deps.pendingUserInputs]) {
        for (const entryKey of map.keys()) {
          if (entryKey.startsWith(prefix)) map.delete(entryKey);
        }
      }
    },

    onSessionEvent(workspace: LCodeAgentWorkspaceTarget, event: LCodeSessionEvent): void {
      if (event.type !== "permission.resolved") return;
      const requestId = readRecordString(event.payload, "requestId");
      if (requestId) {
        clearRequest({ ...workspace, sessionId: event.sessionId }, requestId);
      }
    },

    onCommandAck(
      workspace: LCodeAgentWorkspaceTarget,
      envelope: { type: string; sessionId?: string | null; payload?: unknown },
      ack: { status: string },
    ): void {
      if (
        envelope.type !== "resolveInteraction" ||
        !envelope.sessionId ||
        (ack.status !== "accepted" && ack.status !== "duplicate")
      ) {
        return;
      }
      const interactionId = readRecordString(envelope.payload, "interactionId");
      if (interactionId) {
        clearRequest({ ...workspace, sessionId: envelope.sessionId }, interactionId);
      }
    },

    reconcileFrame(
      workspace: LCodeAgentWorkspaceTarget,
      client: TClient,
      wire: ConversationTopicWireCandidate,
    ): void {
      if (wire.kind !== "complete" || !wire.topic.startsWith(CONVERSATION_TOPIC_PREFIX)) {
        return;
      }
      const sessionId = wire.topic.slice(CONVERSATION_TOPIC_PREFIX.length);
      if (!sessionId) return;

      const activeIds = readAuthoritativePendingInteractionIds(wire.frame);
      if (!activeIds) return;

      const prefix = `${deps.sessionKey({ ...workspace, sessionId })}\u0000`;
      for (const map of [deps.pendingPermissions, deps.pendingUserInputs]) {
        for (const [entryKey, pending] of map) {
          if (pending.client !== client || !entryKey.startsWith(prefix)) continue;
          const requestId = entryKey.slice(prefix.length);
          if (!activeIds.has(requestId)) map.delete(entryKey);
        }
      }
    },
  };
}

function readAuthoritativePendingInteractionIds(frame: unknown): Set<string> | undefined {
  if (!isRecord(frame) || !isRecord(frame.payload)) return undefined;
  const { payload } = frame;
  let pendingInteractions: unknown;
  if (payload.kind === "snapshot" && isRecord(payload.snapshot)) {
    pendingInteractions = payload.snapshot.pendingInteractions;
  } else if (payload.kind === "deltas" && Array.isArray(payload.deltas)) {
    for (let index = payload.deltas.length - 1; index >= 0; index -= 1) {
      const delta = payload.deltas[index];
      if (
        isRecord(delta) &&
        delta.op === "state.updated" &&
        isRecord(delta.patch) &&
        "pendingInteractions" in delta.patch
      ) {
        pendingInteractions = delta.patch.pendingInteractions;
        break;
      }
    }
  }
  if (!Array.isArray(pendingInteractions)) return undefined;

  const ids = new Set<string>();
  for (const item of pendingInteractions) {
    if (!isRecord(item) || typeof item.interactionId !== "string") return undefined;
    ids.add(item.interactionId);
  }
  return ids;
}

function readRecordString(value: unknown, key: string): string | undefined {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return typeof field === "string" && field.length > 0 ? field : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
