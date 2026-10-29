import { isActiveCompactionBoundaryPart, type MessageWithParts } from "@lcode/contracts";
import type { RuntimeMessageMetadata } from "./message-history.js";

/** Derived exclusively from the already-loaded active transcript, never from user text. */
export function compactMessageProvenance(messages: readonly MessageWithParts[]) {
  const result = new Map<string, RuntimeMessageMetadata["compactProvenance"]>();
  const boundary = messages.findLast((message) =>
    message.parts.some(isActiveCompactionBoundaryPart),
  );
  const segment = boundary?.parts.find((part) => part.type === "compaction");
  if (segment?.type === "compaction" && segment.compactBoundary?.preservedSegment) {
    const ids = segment.compactBoundary.preservedSegment;
    const start = messages.findIndex((message) => message.info.id === ids.headMessageId);
    const end = messages.findIndex((message) => message.info.id === ids.tailMessageId);
    if (start >= 0 && end >= start)
      for (const message of messages.slice(start, end + 1))
        result.set(String(message.info.id), "preserved_tail");
  }
  for (const message of messages)
    if (message.info.semantics?.kind === "compact_summary")
      result.set(String(message.info.id), "summary");
  return result;
}
