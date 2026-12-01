import assert from "node:assert/strict";
import test from "node:test";
import type { MessageId, MessageWithParts, SessionId, SessionInfo } from "@lcode/contracts";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";
import { loadHydrationSubagentsSeed } from "./subagent-hydration-seed.js";

function makeAgentToolMessage(
  sessionId: string,
  parts: Array<{
    callId: string;
    childSessionId: string;
    runInBackground?: boolean;
    status?: "completed" | "running";
  }>,
): MessageWithParts {
  return {
    info: {
      id: "msg-a1" as MessageId,
      sessionID: sessionId as SessionId,
      role: "assistant",
      parentID: "msg-u1" as MessageId,
      time: { created: 10, completed: 20 },
    },
    parts: parts.map((item, index) => ({
      id: `part-${index + 1}`,
      sessionID: sessionId as SessionId,
      messageID: "msg-a1" as MessageId,
      type: "tool" as const,
      callID: item.callId,
      tool: "Agent",
      state:
        item.status === "running"
          ? {
              status: "running" as const,
              input: {
                description: `Task ${index + 1}`,
                subagent_type: "general-purpose",
                ...(item.runInBackground ? { run_in_background: true } : {}),
              },
              metadata: { childSessionId: item.childSessionId },
              time: { start: 10 },
            }
          : {
              status: "completed" as const,
              input: {
                description: `Task ${index + 1}`,
                subagent_type: "general-purpose",
                ...(item.runInBackground ? { run_in_background: true } : {}),
              },
              output: JSON.stringify({
                status: item.runInBackground ? "async_launched" : "completed",
                childSessionId: item.childSessionId,
              }),
              metadata: { childSessionId: item.childSessionId },
              time: { start: 10, end: 20 },
            },
    })),
  } as unknown as MessageWithParts;
}

test("loadHydrationSubagentsSeed skips child message reads for completed foreground subagents while validating background children", async () => {
  const parentId = "parent-1" as SessionId;
  const parentSession = {
    id: parentId,
    taskType: "interactive",
    directory: "/repo",
    time: { created: 1, updated: 100 },
  } as SessionInfo;
  const messageReads: string[] = [];
  const childSessions = new Map<string, SessionInfo>([
    [
      "child-done",
      {
        id: "child-done" as SessionId,
        parentID: parentId,
        taskType: "subagent_child",
        directory: "/repo",
        time: { created: 10, updated: 20 },
      } as SessionInfo,
    ],
    [
      "child-bg-running",
      {
        id: "child-bg-running" as SessionId,
        parentID: parentId,
        taskType: "subagent_child",
        directory: "/repo",
        time: { created: 11, updated: 21 },
      } as SessionInfo,
    ],
    [
      "child-bg-done",
      {
        id: "child-bg-done" as SessionId,
        parentID: parentId,
        taskType: "subagent_child",
        directory: "/repo",
        time: { created: 12, updated: 22 },
      } as SessionInfo,
    ],
  ]);

  const context = {
    sessions: new Map(),
    deps: {
      sessionStore: {
        getSession: async (id: SessionId) => childSessions.get(String(id)) ?? null,
        messages: async ({ sessionID }: { sessionID: SessionId }) => {
          messageReads.push(String(sessionID));
          if (String(sessionID) === "child-bg-done") {
            return [
              {
                info: {
                  id: "cm-1" as MessageId,
                  sessionID,
                  role: "assistant",
                  parentID: "cu-1" as MessageId,
                  finish: "stop",
                  time: { created: 12, completed: 22 },
                },
                parts: [
                  {
                    id: "cp-1",
                    sessionID,
                    messageID: "cm-1" as MessageId,
                    type: "text",
                    text: "done",
                  },
                ],
              },
            ] as MessageWithParts[];
          }
          return [];
        },
      },
    },
  } as unknown as LCodeProtocolAgentServerContext;

  const messages = [
    makeAgentToolMessage(parentId, [
      { callId: "c1", childSessionId: "child-done" },
      { callId: "c2", childSessionId: "child-bg-running", runInBackground: true },
      { callId: "c3", childSessionId: "child-bg-done", runInBackground: true },
      { callId: "c4", childSessionId: "ghost-child" },
    ]),
  ];

  const seed = await loadHydrationSubagentsSeed({
    context,
    sessionId: parentId,
    parentSession,
    messages,
  });

  assert.deepEqual(seed.childSessionIds, ["child-done", "child-bg-running", "child-bg-done"]);
  assert.deepEqual(
    seed.running.map((item) => item.childSessionId),
    ["child-bg-running"],
  );
  // 前台已完成的 child-done 不应触发任何 store.messages 读取；仅未知终态的后台子任务按需读取。
  assert.deepEqual(messageReads.sort(), ["child-bg-done", "child-bg-running"]);
});
