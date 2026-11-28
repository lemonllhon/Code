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
  assert.deepEqual(reminders(entries, 0), []);
});

test("large ranges in one file share its slot and leave room for another file", () => {
  const readFileState = new Map(
    Array.from(
      { length: 5 },
      (_, index) =>
        [
          `range-${index}`,
          {
            ...candidate,
            offset: index * 100 + 1,
            content: "x".repeat(11_000),
            readAt: new Date(20 - index),
          },
        ] as const,
    ),
  );
  readFileState.set("other", {
    ...candidate,
    path: "/fixture/other.ts",
    content: "required contract",
  });
  const entries = buildPostCompactReadStateReminderEntries({
    readFileState,
    maxFiles: 2,
    maxFileApproxTokens: 2_000,
    maxTotalApproxTokens: 8_000,
  });
  assert.equal(entries.length, 2);
  assert.match(JSON.stringify(entries[0]), /around lines 1, 101, 201, 301, 401/u);
  assert.match(JSON.stringify(entries[1]), /required contract/u);
});

test("folded body origin marks a cache entry even without a portable revision", () => {
  const noRevision = {
    ...candidate,
    revisionId: undefined,
    contentToolCallId: "call-read",
  };
  const readFileState = new Map([["range", noRevision]]);
  markFoldedReadRangesForReplay(readFileState, [], [], new Set(["call-read"]));
  assert.equal(readFileState.get("range")?.needsContentReplay, true);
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

test("same path and revision on another member cannot stand in for a folded Read", () => {
  const scoped = (key: string, id: string) =>
    preserved({ callId: id }).map((entry) =>
      entry.kind !== "attachment" && entry.readFile
        ? { ...entry, readFile: { ...entry.readFile, workspaceKey: key } }
        : entry,
    );
  const a = scoped("device-A", "a-read");
  const b = scoped("device-B", "b-read");
  for (const [scope, replay] of [
    ["device-A", true],
    ["device-B", false],
  ] as const) {
    const state = new Map([["range", { ...candidate }]]);
    markFoldedReadRangesForReplay(state, [...a, ...b], b, new Set(["a-read"]), scope, false);
    assert.equal(Boolean(state.get("range")?.needsContentReplay), replay);
  }
});

test("post-compact reminders identify the member and share the file budget across scopes", () => {
  const a = { workspaceKey: "A", memberId: "a", reads: new Map([["r", candidate]]) };
  const b = {
    workspaceKey: "B",
    memberId: "b",
    reads: new Map([["r", { ...candidate, content: "other member" }]]),
  };
  const entries = buildPostCompactReadStateReminderEntries({ members: [a, b], maxFiles: 2 });
  assert.equal(entries.length, 2);
  assert.match(JSON.stringify(entries[1]), /projectMemberId.*other member/su);
  assert.equal(
    buildPostCompactReadStateReminderEntries({ members: [a, b], maxFiles: 1 }).length,
    1,
  );
});
