import assert from "node:assert/strict";
import test from "node:test";
import {
  selectPortableSessionTranscript,
  selectActiveSessionTranscript,
} from "./active-transcript.js";
import type { MessageWithParts, MessageId } from "../interfaces/index.js";

test("native readable recovery uses only active branch originals; ordinary compaction projection is unchanged", () => {
  const message = (id: string, text: string): MessageWithParts =>
    ({ info: { id, role: "user" }, parts: [{ type: "text", text }] }) as MessageWithParts;
  const records = [
    message("kept", "old evidence"),
    {
      ...message("native", "native placeholder"),
      parts: [
        {
          type: "compaction",
          compactBoundary: { nativeWindow: { payload: "opaque" }, summaryMessageIds: ["native"] },
        },
      ],
    },
    message("target", "edited-away query"),
    message("discarded", "discarded evidence"),
    message("rewind", "rewind notice"),
    message("new", "current query"),
  ] as MessageWithParts[];
  const result = selectPortableSessionTranscript(records, {
    rewindTargetMessageId: "target" as MessageId,
    rewindCreatedMessageId: "rewind" as MessageId,
  });
  assert.match(JSON.stringify(result), /old evidence/);
  assert.doesNotMatch(JSON.stringify(result), /discarded evidence|edited-away query|opaque/);
  const ordinary = [message("normal", "visible")];
  assert.deepEqual(
    selectPortableSessionTranscript(ordinary),
    selectActiveSessionTranscript(ordinary),
  );
});
