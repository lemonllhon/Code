import assert from "node:assert/strict";
import test from "node:test";
import {
  createArchivedToolResultFolder,
  createArchivedToolResultIndex,
  toolResultPreview,
} from "./tool-result-folding.js";
import type { LocalMicrocompactMessage } from "./microcompact.js";
import { formatGenericPersistedOutputContent } from "../tool/result-persistence-format.js";

test("already archived artifacts and failed tools keep their original model-facing result", () => {
  const artifact = formatGenericPersistedOutputContent({
    content: "long output".repeat(500),
    originalBytes: 5500,
    persistedPath: "/fixture/artifact.txt",
  });
  const tool = { role: "tool", toolCallId: "fixture", toolName: "Bash" };
  const fold = createArchivedToolResultFolder("sess_fixture", []);
  assert.equal(fold({ ...tool, content: artifact }), undefined);
  assert.equal(fold({ ...tool, content: "error details", isError: true }), undefined);
});

test("structured previews are bounded; logs preserve partial head/tail; full hash reference remains", () => {
  assert.match(
    toolResultPreview(JSON.stringify({ matches: Array(200).fill("fixture"), version: "v1" })),
    /array\(200\)/,
  );
  const preview = toolResultPreview("start" + "x".repeat(400_000) + "end");
  assert.ok(preview.length < 1200);
  assert.match(preview, /start[\s\S]*end/);
});

test("exact dedup requires tool, full input, explicit version, content and mutation epoch", () => {
  const messages: LocalMicrocompactMessage[] = [];
  for (let i = 0; i < 7; i++) {
    messages.push({
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: `c${i}`,
          name: i === 5 ? "Edit" : "Read",
          input: { path: i === 2 ? "other" : "fixture", member: i === 3 ? "remote" : "local" },
        },
      ],
    });
    messages.push({
      role: "tool",
      content:
        i === 6
          ? "same unversioned content"
          : JSON.stringify({ version: i === 4 ? "v2" : "v1", data: "x".repeat(4096) }),
      toolCallId: `c${i}`,
      toolName: i === 5 ? "Edit" : "Read",
    });
  }
  const folder = createArchivedToolResultFolder("fixture", messages);
  const results = messages.filter((m) => m.role === "tool").map(folder);
  assert.match(results[1]!, /Exact duplicate of archived call c0/);
  for (const index of [0, 2, 3, 4, 5]) assert.doesNotMatch(results[index]!, /Exact duplicate/);
  assert.equal(results[6], undefined);
  assert.match(results[1]!, /contentHash/);
});

test("replayed batches share the historical index and make independent dedup decisions", () => {
  let scans = 0;
  const content = JSON.stringify({ version: "v1", data: "x".repeat(4096) });
  const messages = ["first", "second"].flatMap((id) => [
    { role: "assistant", content: "", toolCalls: [{ id, name: "Read", input: { path: "a" } }] },
    { role: "tool", content, toolCallId: id, toolName: "Read" },
  ]);
  const counted = Object.assign([...messages], {
    [Symbol.iterator]() {
      scans++;
      return messages.values();
    },
  });
  const folder = createArchivedToolResultIndex(counted);
  const batch = folder("sess_fixture", undefined, true);
  assert.match(batch(messages[1]!)!, /Partial historical preview/u);
  assert.match(batch(messages[3]!)!, /Exact duplicate/u);
  assert.match(
    folder("sess_fixture", undefined, true)(messages[3]!)!,
    /Partial historical preview/u,
  );
  assert.equal(scans, 1);
});

test("command and search folding preserves explicit conclusions and paths without inventing success", () => {
  const command = toolResultPreview(
    JSON.stringify({
      exitCode: 1,
      stdout: "irrelevant\n".repeat(5_000) + "Tests: 2 failed, 10 passed",
      stderr: "error TS123: fixture",
    }),
    "Bash",
  );
  assert.match(command, /exitCode: 1/);
  assert.match(command, /2 failed/);
  assert.match(command, /TS123/);
  assert.ok(command.length < 1200);
  const matches = toolResultPreview(
    JSON.stringify({
      matches: [{ path: "C:\\fixture\\source.ts", line: 42, text: "matched declaration" }],
    }),
    "Grep",
  );
  assert.match(matches, /C:\\fixture\\source.ts:42/);
  assert.match(matches, /matched declaration/);
  assert.match(toolResultPreview("silent output", "Bash"), /Partial historical preview/);
  assert.doesNotMatch(toolResultPreview("silent output", "Bash"), /exitCode|succeeded/);
});

test("BashBatch and Outline outputs fold cleanly and Outline preserves read-only dedup epoch", () => {
  const batchPreview = toolResultPreview(
    JSON.stringify({
      status: "failed",
      stdout: "noise\n".repeat(4_000) + "error TS2345: type mismatch",
    }),
    "BashBatch",
  );
  assert.match(batchPreview, /status: failed/);
  assert.match(batchPreview, /TS2345/);

  const outlineContent = JSON.stringify({
    version: "v1",
    symbols: Array.from({ length: 120 }, (_, idx) => `sym_${idx}`),
  });
  const messages: LocalMicrocompactMessage[] = [
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "o1", name: "Outline", input: { path: "src/app.ts" } }],
    },
    { role: "tool", toolCallId: "o1", toolName: "Outline", content: outlineContent },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "o2", name: "Outline", input: { path: "src/app.ts" } }],
    },
    { role: "tool", toolCallId: "o2", toolName: "Outline", content: outlineContent },
  ];
  const folder = createArchivedToolResultFolder("sess_fixture", messages);
  const first = folder(messages[1]!);
  const second = folder(messages[3]!);
  assert.match(first!, /Partial historical preview/);
  assert.match(second!, /Exact duplicate of archived call o1/);
});
