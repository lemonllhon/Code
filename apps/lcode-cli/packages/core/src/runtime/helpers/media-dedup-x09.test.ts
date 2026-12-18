import assert from "node:assert/strict";
import test from "node:test";
import { modelMessageContentToText, type ModelInputMessage } from "@lcode/contracts";
import { projectMessagesForMediaBudget } from "./media-budget.js";

function makeSizedImage(id: string, seed: string, byteSize = 2048, path?: string) {
  const payload = seed.repeat(Math.ceil(byteSize / seed.length)).slice(0, byteSize);
  return {
    type: "image" as const,
    mediaType: "image/png",
    dataUrl: `data:image/png;base64,${payload}`,
    source: {
      id,
      kind: "inline" as const,
      mimeType: "image/png",
      ...(path ? { path } : {}),
    },
  };
}

test("X09 active visual window deduplicates identical large images by content hash and preserves newest copy + unique capacity", () => {
  const messages: ModelInputMessage[] = [
    { role: "user", content: "Inspect repeated and unique screenshots" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "tc-1", name: "Read", input: { file_path: "/repo/unique-a.png" } }],
    },
    {
      role: "tool",
      toolCallId: "tc-1",
      toolName: "Read",
      content: [makeSizedImage("img-a", "AAAA", 2048, "/repo/unique-a.png")],
    },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "tc-2", name: "Read", input: { file_path: "/repo/same-1.png" } }],
    },
    {
      role: "tool",
      toolCallId: "tc-2",
      toolName: "Read",
      content: [makeSizedImage("img-dup-old", "BBBB", 2048, "/repo/same-1.png")],
    },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "tc-3", name: "Read", input: { file_path: "/repo/same-2.png" } }],
    },
    {
      role: "tool",
      toolCallId: "tc-3",
      toolName: "Read",
      content: [makeSizedImage("img-dup-new", "BBBB", 2048, "/repo/same-2.png")],
    },
    { role: "user", content: "What changed?" },
  ];

  const projected = projectMessagesForMediaBudget(messages, {
    latestRealUserMessageIndex: messages.length - 1,
    maxRetainedHistoricalMedia: 2,
  });

  // tc-2 与 tc-3 内容哈希一致：保留 tc-3（较新）与 tc-1（不同图），tc-2 被去重且不挤占 tc-1 配额
  assert.equal(projected.retainedMediaCount, 2);
  assert.equal(projected.omittedMediaCount, 1);

  const uniqueRetained = projected.messages[2]!.content;
  assert.ok(Array.isArray(uniqueRetained) && uniqueRetained.some((b) => b.type === "image"));

  const dupOldText = modelMessageContentToText(projected.messages[4]!.content);
  assert.match(dupOldText, /Duplicate media deduplicated \(sha256=[0-9a-f]{12}, mediaType=image\/png, source=\/repo\/same-1\.png\)/);

  const dupNewRetained = projected.messages[6]!.content;
  assert.ok(Array.isArray(dupNewRetained) && dupNewRetained.some((b) => b.type === "image"));
});
