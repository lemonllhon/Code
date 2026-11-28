import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  cloneMessageForFork,
  clonePartForFork,
  type MessageId,
  type MessagePart,
  type MessageWithParts,
  type PartId,
  type SessionId,
} from "@lcode/contracts";
import { decodeMessageRow, decodePartRow } from "../codecs.js";
import type { MessageRow, PartRow } from "../rows.js";
import { selectionContextManifestSchema } from "./selection-context-schema.js";
import { completeSelectionContextReferenceParents } from "./selection-context-reference-parents.js";

const MAX_CONTEXT_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_CONTEXT_CACHE_ENTRIES = 4;
const caches = new WeakMap<
  DatabaseSync,
  Map<string, { bytes: number; messages: MessageWithParts[] }>
>();

function sourceMessages(db: DatabaseSync, snapshotId: string): MessageWithParts[] {
  const cache = caches.get(db) ?? new Map();
  caches.set(db, cache);
  const hit = cache.get(snapshotId);
  if (hit) {
    cache.delete(snapshotId);
    cache.set(snapshotId, hit);
    return hit.messages;
  }
  const row = db
    .prepare("select manifest from selection_context_snapshot where id=?")
    .get(snapshotId);
  if (!row) throw new Error("Selection context snapshot missing");
  const manifest = selectionContextManifestSchema.parse(JSON.parse(String(row.manifest)));
  const blobs = db
    .prepare(`select b.id,b.data from selection_context_blob b
    join selection_context_member m on m.blob_id=b.id where m.snapshot_id=?`)
    .all(snapshotId) as { id: string; data: string }[];
  const byId = new Map(blobs.map((b) => [b.id, b.data]));
  const decoded = manifest.messages.map((m): MessageWithParts => {
    const data = byId.get(m.info);
    if (!data) throw new Error("Selection context message missing");
    const info = decodeMessageRow({
      id: m.id,
      session_id: manifest.sourceSessionId,
      data,
    } as MessageRow);
    if (info.anchor?.goalBoundary) {
      info.anchor = { ...info.anchor };
      delete info.anchor.goalBoundary;
    }
    return {
      info,
      parts: m.parts.map((p) => {
        const part = byId.get(p.blob);
        if (!part) throw new Error("Selection context part missing");
        return decodePartRow({
          id: p.id,
          session_id: manifest.sourceSessionId,
          message_id: m.id,
          data: part,
        } as PartRow);
      }),
    };
  });
  const messages = completeSelectionContextReferenceParents(decoded);
  // 只缓存不可变源版本，child 的 identity wrapper 不进入全局缓存；限制实际正文体量。
  for (const message of messages) freezeContent(message);
  const bytes = blobs.reduce((n, b) => n + Buffer.byteLength(b.data), 0);
  if (bytes <= MAX_CONTEXT_CACHE_BYTES) {
    cache.set(snapshotId, { bytes, messages });
    while (
      cache.size > MAX_CONTEXT_CACHE_ENTRIES ||
      [...cache.values()].reduce((n, c) => n + c.bytes, 0) > MAX_CONTEXT_CACHE_BYTES
    )
      cache.delete(cache.keys().next().value!);
  }
  return messages;
}

function freezeContent(value: unknown): void {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return;
  for (const child of Object.values(value)) freezeContent(child);
  Object.freeze(value);
}
export function clearSelectionContextCache(db: DatabaseSync): void {
  caches.delete(db);
}

function localId(childId: string, id: string, prefix: string): string {
  const hash = createHash("sha256")
    .update(JSON.stringify([childId, prefix, id]))
    .digest("hex");
  return `${prefix}_${hash.slice(0, 32)}`;
}

/** 与继承读取采用相同的本地 ID、缺失 parent 补位和排除规则；计数不解析 part 正文。 */
export function inheritedSelectionMessageIds(db: DatabaseSync, childId: SessionId): string[] {
  const attachment = db
    .prepare("select snapshot_id from selection_context_attachment where session_id=?")
    .get(childId);
  if (!attachment) return [];
  const rows = db
    .prepare(`
    select json_extract(m.value,'$.id') as id, json_extract(b.data,'$.parentID') as parent,
      json_extract(b.data,'$.role') as role
    from selection_context_snapshot s, json_each(s.manifest,'$.messages') m
    join selection_context_blob b on b.id=json_extract(m.value,'$.info') where s.id=?`)
    .all(attachment.snapshot_id!);
  const ids = new Set<string>();
  for (const row of rows) {
    ids.add(localId(childId, String(row.id), "msg"));
    if (row.role === "assistant" && row.parent)
      ids.add(localId(childId, String(row.parent), "msg"));
  }
  for (const row of db
    .prepare(
      "select item_id from selection_context_exclusion where session_id=? and kind='message'",
    )
    .iterate(childId))
    ids.delete(String(row.item_id));
  return [...ids];
}

export function readInheritedSelectionContext(
  db: DatabaseSync,
  childId: SessionId,
  limit?: number,
): MessageWithParts[] {
  const attachment = db
    .prepare("select snapshot_id from selection_context_attachment where session_id=?")
    .get(childId);
  if (!attachment) return [];
  const source = sourceMessages(db, String(attachment.snapshot_id));
  const messageIds = new Map<MessageId, MessageId>();
  const partIds = new Map<PartId, PartId>();
  const turnIds = new Map<string, string>();
  const productIds = new Map<string, string>();
  const targetIds = new Map<string, string>();
  const verificationIds = new Map<string, string>();
  const toolIds = new Map<string, string>();
  for (const m of source) {
    messageIds.set(m.info.id, localId(childId, m.info.id, "msg") as MessageId);
    const anchor = m.info.anchor;
    if (anchor?.turnId) turnIds.set(anchor.turnId, localId(childId, anchor.turnId, "turn"));
    if (anchor?.productTurnId)
      productIds.set(anchor.productTurnId, localId(childId, anchor.productTurnId, "product"));
    for (const p of m.parts) {
      partIds.set(p.id, localId(childId, p.id, "part") as PartId);
      if (p.type === "tool") {
        toolIds.set(p.callID, localId(childId, p.callID, "tool"));
        if (p.state.status === "completed")
          for (const a of p.state.attachments ?? [])
            partIds.set(a.id, localId(childId, a.id, "part") as PartId);
      }
      if (p.type === "timeline") {
        if (p.anchorTurnId) turnIds.set(p.anchorTurnId, localId(childId, p.anchorTurnId, "turn"));
        if (p.timelineType === "goal_verification") {
          targetIds.set(p.targetId, localId(childId, p.targetId, "target"));
          verificationIds.set(p.verificationId, localId(childId, p.verificationId, "verify"));
        }
      }
      if (p.type === "compaction" && p.compactBoundary?.turnId)
        turnIds.set(p.compactBoundary.turnId, localId(childId, p.compactBoundary.turnId, "turn"));
    }
  }
  for (const message of source) {
    const product = message.info.anchor?.productTurnId;
    if (product && messageIds.has(product as MessageId))
      productIds.set(product, messageIds.get(product as MessageId)!);
  }
  const exclusions = db
    .prepare("select kind,item_id from selection_context_exclusion where session_id=?")
    .all(childId) as { kind: string; item_id: string }[];
  const removedMessages = new Set(
    exclusions.filter((e) => e.kind === "message").map((e) => e.item_id),
  );
  const removedParts = new Set(exclusions.filter((e) => e.kind === "part").map((e) => e.item_id));
  let remaining = limit ?? Infinity;
  return source.flatMap((m) => {
    if (remaining <= 0) return [];
    const id = messageIds.get(m.info.id)!;
    if (removedMessages.has(id)) return [];
    remaining--;
    const info = cloneMessageForFork(m.info, {
      forkedSessionId: childId,
      messageIdMap: messageIds,
      nextMessageId: id,
      turnIdMap: turnIds,
      productTurnIdMap: productIds,
      strictLocalReferences: true,
    });
    return [
      {
        info: {
          ...info,
          visibility: "model-only" as const,
          semantics: {
            origin: info.semantics?.origin ?? "migration",
            kind: info.semantics?.kind ?? "system_reminder",
            ...(info.semantics?.source ? { source: info.semantics.source } : {}),
            uiVisibility: "hidden" as const,
            providerVisibility: info.semantics?.providerVisibility ?? "visible",
            transcriptVisibility: "hidden" as const,
          },
        },
        parts: m.parts.flatMap((p): MessagePart[] => {
          const partId = partIds.get(p.id)!;
          if (removedParts.has(partId)) return [];
          return [
            clonePartForFork(p, {
              forkedSessionId: childId,
              nextMessageId: id,
              nextPartId: partId,
              partIdMap: partIds,
              messageIdMap: messageIds,
              turnIdMap: turnIds,
              targetIdMap: targetIds,
              verificationIdMap: verificationIds,
              toolCallIdMap: toolIds,
              strictLocalReferences: true,
            }),
          ];
        }),
      },
    ];
  });
}

export function mergeInheritedSelectionContext(
  db: DatabaseSync,
  childId: SessionId,
  local: MessageWithParts[],
  inherited = readInheritedSelectionContext(db, childId),
): MessageWithParts[] {
  if (!inherited.length) return local;
  const overrides = new Map(local.map((m) => [m.info.id, m]));
  const result = inherited.map((m) => {
    const next = overrides.get(m.info.id);
    if (!next) return m;
    overrides.delete(m.info.id);
    const parts = new Map(m.parts.map((p) => [p.id, p]));
    for (const p of next.parts) parts.set(p.id, p);
    return { info: next.info, parts: [...parts.values()] };
  });
  return [...result, ...overrides.values()];
}
