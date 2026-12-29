import assert from "node:assert/strict";
import test from "node:test";
import { resolveChatPlaceholderKey } from "./chatPlaceholder.js";

test("resolveChatPlaceholderKey keeps follow-up placeholder while connecting an existing session", () => {
  assert.equal(
    resolveChatPlaceholderKey({
      hasHistoryMessages: false,
      isTaskProcessing: false,
    }),
    "chat.placeholder.newTask",
  );
  assert.equal(
    resolveChatPlaceholderKey({
      hasHistoryMessages: false,
      isTaskProcessing: false,
      compactNewTask: true,
    }),
    "chat.placeholder.newTaskMobile",
  );
  assert.equal(
    resolveChatPlaceholderKey({
      hasHistoryMessages: false,
      isTaskProcessing: false,
      isKnownSessionConnecting: true,
    }),
    "chat.placeholder.followUpAsk",
  );
  assert.equal(
    resolveChatPlaceholderKey({
      hasHistoryMessages: false,
      isTaskProcessing: true,
      isKnownSessionConnecting: true,
    }),
    "chat.placeholder.followUpQueue",
  );
  assert.equal(
    resolveChatPlaceholderKey({
      hasHistoryMessages: true,
      isTaskProcessing: true,
    }),
    "chat.placeholder.followUpQueue",
  );
});
