import assert from "node:assert/strict";
import test from "node:test";
import type { MessageWithParts, SessionId, SessionInfo } from "@lcode/contracts";
import { projectSessionHistorySearchText } from "./session-history-search.js";

test("X02 projectSessionHistorySearchText skips assistant replies when userMessagesOnly is true", () => {
  const session: SessionInfo = {
    id: "sess-x02" as SessionId,
    title: "Refactor auth middleware",
    directory: "/repo",
    taskType: "interactive",
    time: { created: 1000, updated: 2000 },
  } as SessionInfo;

  const messages: MessageWithParts[] = [
    {
      info: {
        id: "m-1",
        sessionID: session.id,
        role: "user",
        time: { created: 1001 },
      },
      parts: [{ id: "p-1", sessionID: session.id, messageID: "m-1", type: "text", text: "Please fix token_refresh_jitter bug" }],
    },
    {
      info: {
        id: "m-2",
        sessionID: session.id,
        role: "assistant",
        time: { created: 1002 },
      },
      parts: [
        {
          id: "p-2",
          sessionID: session.id,
          messageID: "m-2",
          type: "text",
          text: "ASSISTANT_ONLY_DIAGNOSTIC_SIGNATURE explained in detail",
        },
      ],
    },
  ] as unknown as MessageWithParts[];

  const fullProjection = projectSessionHistorySearchText({ session, messages });
  assert.ok(fullProjection.searchText.includes("token_refresh_jitter"));
  assert.ok(fullProjection.searchText.includes("ASSISTANT_ONLY_DIAGNOSTIC_SIGNATURE"));

  const userOnlyProjection = projectSessionHistorySearchText({
    session,
    messages,
    userMessagesOnly: true,
  });
  assert.ok(userOnlyProjection.searchText.includes("token_refresh_jitter"));
  assert.equal(userOnlyProjection.searchText.includes("ASSISTANT_ONLY_DIAGNOSTIC_SIGNATURE"), false);
});
