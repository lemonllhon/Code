import type { MemoryRecallMuteChangedPayload, SessionEvent } from "@lcode/contracts";
import {
  MEMORY_RECALL_PROJECTION_MAX_ITEMS,
  mutedMemoryFilenamesSchema,
  type ConversationDelta,
  type MemoryRecallItem,
} from "@lcode/shared/lcode-protocol-v4";
import type { ProductProjectionState } from "./product-projection-state.js";

type MemoryMuteHost = Pick<ProductProjectionState, "snapshot">;

export function mergeMemoryRecallItems(
  existing: readonly MemoryRecallItem[] | undefined,
  incoming: readonly MemoryRecallItem[],
): MemoryRecallItem[] | undefined {
  if (incoming.length === 0) return undefined;
  const byFilename = new Map<string, MemoryRecallItem>();
  for (const item of existing ?? []) {
    byFilename.set(item.filename, item);
  }
  let changed = false;
  for (const item of incoming) {
    const prev = byFilename.get(item.filename);
    if (
      prev &&
      prev.title === item.title &&
      prev.description === item.description &&
      prev.type === item.type &&
      prev.injected === item.injected
    ) {
      continue;
    }
    byFilename.set(item.filename, item);
    changed = true;
  }
  if (!changed) return undefined;
  return [...byFilename.values()].slice(-MEMORY_RECALL_PROJECTION_MAX_ITEMS);
}

export function onMemoryRecallMuteChanged(
  host: MemoryMuteHost,
  event: SessionEvent,
): ConversationDelta[] {
  const payload = event.payload as MemoryRecallMuteChangedPayload;
  const parsed = mutedMemoryFilenamesSchema.safeParse(payload.mutedFilenames);
  if (!parsed.success) return [];
  const next = [...new Set(parsed.data)].sort();
  const prev = host.snapshot.config.mutedMemoryFilenames ?? [];
  if (prev.length === next.length && prev.every((value, index) => value === next[index])) {
    return [];
  }
  return [
    {
      op: "state.updated",
      patch: {
        config: {
          ...host.snapshot.config,
          mutedMemoryFilenames: next,
        },
      },
    },
  ];
}
