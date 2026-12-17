import assert from "node:assert/strict";
import test from "node:test";
import {
  getConversationMessageProjectionPolicy,
  isLCodeCompactSummaryMessage,
} from "@lcode/shared";
import type { MessageWithParts } from "@lcode/contracts";
import { mapSnapshotMessages } from "./session-snapshot-messages.js";

test("task-index projectionProfile strips heavy tool, reasoning, and inline image artifacts while preserving visible text and compaction semantics", async () => {
  let artifactReads = 0;
  const app = {
    readToolResultArtifact: async (uri: string) => {
      artifactReads += 1;
      const content = Buffer.alloc(512 * 1024, 7).toString("base64");
      return {
        uri,
        bytes: Buffer.byteLength(content, "utf8"),
        content,
        contentType: "image/png",
      };
    },
  };

  const largeToolOutput = "T".repeat(512 * 1024);
  const largeReasoning = "R".repeat(256 * 1024);
  const messages = [
    {
      info: {
        id: "msg_user_1",
        sessionID: "sess_1",
        role: "user",
        time: { created: 100 },
      },
      parts: [
        {
          id: "part_user_text",
          sessionID: "sess_1",
          messageID: "msg_user_1",
          type: "text",
          text: "Inspect the build error",
        },
        {
          id: "part_user_img",
          sessionID: "sess_1",
          messageID: "msg_user_1",
          type: "file",
          mime: "image/png",
          filename: "screen.png",
          url: "lcode-artifact://sess_1/screen",
        },
      ],
    },
    {
      info: {
        id: "msg_compact_user",
        sessionID: "sess_1",
        role: "user",
        time: { created: 150 },
      },
      parts: [
        {
          id: "part_compact",
          sessionID: "sess_1",
          messageID: "msg_compact_user",
          type: "compaction",
          auto: true,
        },
        {
          id: "part_compact_text",
          sessionID: "sess_1",
          messageID: "msg_compact_user",
          type: "text",
          text: "Compacted model context summary",
        },
      ],
    },
    {
      info: {
        id: "msg_assistant_1",
        sessionID: "sess_1",
        parentID: "msg_user_1",
        role: "assistant",
        providerId: "openai",
        modelId: "gpt-5.4",
        finish: "stop",
        time: { created: 200, completed: 260 },
      },
      parts: [
        {
          id: "part_reasoning",
          sessionID: "sess_1",
          messageID: "msg_assistant_1",
          type: "reasoning",
          text: largeReasoning,
        },
        {
          id: "part_tool",
          sessionID: "sess_1",
          messageID: "msg_assistant_1",
          type: "tool",
          tool: "Bash",
          callID: "call_1",
          state: {
            status: "completed",
            input: { command: "pnpm test" },
            output: largeToolOutput,
            time: { start: 210, end: 240 },
          },
        },
        {
          id: "part_reply",
          sessionID: "sess_1",
          messageID: "msg_assistant_1",
          type: "text",
          text: "All tests now pass.",
        },
      ],
    },
  ] as unknown as MessageWithParts[];

  const lightweight = await mapSnapshotMessages(app, messages, {
    projectionProfile: "task-index",
  });
  assert.equal(artifactReads, 0);
  assert.deepEqual(
    lightweight[0]?.parts.map((part) => part.type),
    ["text"],
  );
  assert.deepEqual(
    lightweight[2]?.parts.map((part) => part.type),
    ["text"],
  );
  assert.equal(isLCodeCompactSummaryMessage(lightweight[1]!), true);
  assert.equal(getConversationMessageProjectionPolicy(lightweight[0]!), "realUserInput");
  assert.equal(getConversationMessageProjectionPolicy(lightweight[2]!), "visibleAssistant");
  assert.deepEqual(lightweight[2]?.info.model, {
    providerId: "openai",
    modelId: "gpt-5.4",
  });

  const full = await mapSnapshotMessages(app, messages);
  assert.equal(artifactReads, 1);
  const fullBytes = Buffer.byteLength(JSON.stringify(full), "utf8");
  const lightweightBytes = Buffer.byteLength(JSON.stringify(lightweight), "utf8");
  assert.ok(
    lightweightBytes < fullBytes * 0.01,
    `expected >99% payload reduction, got lightweight=${lightweightBytes} vs full=${fullBytes}`,
  );
});
