import assert from "node:assert/strict";
import test from "node:test";
import type { ReadFileStateEntry } from "../../tool/types.js";
import {
  createRuntimeToolResultEntry,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import {
  buildPostCompactReadStateReminderEntries,
  markFoldedReadRangesForReplay,
} from "./compact-post-reminders.js";

const path = "/fixture/component.ts";
const candidate: ReadFileStateEntry = {
  path,
  content: "first\nsecond\nthird",
  offset: 20,
  limit: 3,
  revisionId: "revision-a",
  readAt: new Date(1),
  isPartialView: false,
};

function preserved({
  offset = 20,
  text = "20\tfirst\n21\tsecond\n22\tthird",
  revisionId = "revision-a",
  failed = false,
  callId = "call-read",
} = {}): RuntimeMessageEntry[] {
  return [
    {
      message: {
        role: "assistant",
        content: "",
        toolCalls: [{ id: callId, name: "Read", input: { file_path: path, offset } }],
      },
    },
    {
      ...createRuntimeToolResultEntry(callId, "Read", text, failed),
      readFile: { path, startLine: offset, lineCount: 3, revisionId },
    },
  ];
}

function reminders(preservedEntries: RuntimeMessageEntry[], maxTotalApproxTokens = 1000): string[] {
  return buildPostCompactReadStateReminderEntries({
    readFileState: new Map([["read", candidate]]),
    preservedEntries,
    maxTotalApproxTokens,
  }).flatMap((entry) => (entry.kind === "attachment" ? [entry.content] : []));
}

test("post-compact reminders skip only successful, visible reads of the same version", () => {
  assert.deepEqual(reminders(preserved()), []);
  const absent = preserved().slice(0, 1);
  const failed = preserved({ failed: true });
  const differentRange = preserved({ offset: 310, text: "310\tfirst\n311\tsecond\n312\tthird" });
  const stale = preserved({ revisionId: "other-version" });
  const archived = preserved({ text: "[Archived tool result] 20\tfirst" });
  for (const entries of [absent, failed, differentRange, stale, archived]) {
    assert.match(reminders(entries).join("\n"), /20\tfirst.*21\tsecond.*22\tthird/s);
  }
});

test("post-compact reminders restore only uncovered lines within the existing budget", () => {
  const entries = preserved({ offset: 21, text: "21\tsecond\n22\tthird" });
  const text = reminders(entries).join("\n");
  assert.match(text, /20\tfirst/);
  assert.doesNotMatch(text, /21\tsecond|22\tthird/);
  assert.match(reminders(entries, 0).join("\n"), /20.*Read/s);
});

test("folded Read ranges keep their edit version but require replay of missing contents", () => {
  const original = preserved();
  const entries = new Map([
    ["affected", candidate],
    ["another-revision", { ...candidate, revisionId: "revision-b" }],
    ["still-visible", { ...candidate, offset: 22, content: "third" }],
  ]);
  const visible = preserved({ offset: 22, text: "22\tthird", callId: "visible" });
  markFoldedReadRangesForReplay(entries, original, visible, new Set(["call-read"]));
  assert.equal(entries.get("affected")?.needsContentReplay, true);
  assert.equal(entries.get("affected")?.revisionId, candidate.revisionId);
  assert.equal(entries.get("another-revision")?.needsContentReplay, undefined);
  assert.equal(entries.get("still-visible")?.needsContentReplay, undefined);
});
