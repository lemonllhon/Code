import {
  createSessionId,
  createProjectId,
  createMessageId,
  createPartId,
  type SessionId,
  type SessionStorePort,
} from "@lcode/contracts";
import { createMockRuntime } from "../../core/src/runtime/methods/lint-runtime-fixture.js";
import { hydrateMessageHistoryFromSession } from "../../core/src/agent/session-history-hydrator.js";

export async function createBackgroundCompactFixture(
  store: SessionStorePort,
  sessionId = createSessionId(),
  workspacePath = process.cwd(),
): Promise<
  Pick<ReturnType<typeof createMockRuntime>, "runtime" | "model"> & { sessionId: SessionId }
> {
  const { runtime, model } = createMockRuntime(
    { compact: { enabled: true } },
    undefined,
    sessionId,
    { sessionStore: store },
  );
  Object.assign(model.properties, { contextWindow: 1_000_000 });
  model.streamText = async function* () {
    yield { type: "text_start", id: "answer" };
    yield { type: "text_delta", id: "answer", text: "Fixture summary" };
    yield { type: "text_end", id: "answer" };
    yield {
      type: "finish",
      finishReason: "stop",
      usage: {
        inputTokens: 100,
        outputTokens: 2,
        cacheReadTokens: 0,
        cacheReadTokensReported: true,
        cacheWriteTokensReported: false,
        serverToolUse: { webSearchRequests: 1 },
      },
    };
  };
  runtime.workspaceRoot = workspacePath;
  await store.createSession({
    id: sessionId,
    projectID: createProjectId(),
    slug: "fixture",
    directory: workspacePath,
    title: "Fixture",
    version: "test",
  });
  for (let i = 0; i < 8; i++) {
    for (const role of ["user", "assistant"] as const) {
      const id = createMessageId();
      await store.saveMessage({
        id,
        role,
        agent: "fixture",
        sessionID: sessionId,
        time: { created: Date.now() + i },
        ...(role === "assistant"
          ? {
              parentID: createMessageId(),
              finish: "stop",
              mode: "build",
              path: { root: process.cwd(), cwd: process.cwd() },
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            }
          : {}),
      } as never);
      await store.savePart({
        id: createPartId(),
        messageID: id,
        sessionID: sessionId,
        type: "text",
        text: role === "user" ? `question-${i}` : "x".repeat(100_000),
      });
      runtime.latestConversationMessageId = id;
    }
  }
  await hydrateMessageHistoryFromSession({
    history: runtime.messageHistory,
    messages: await store.messages({ sessionID: sessionId }),
  });
  runtime.persistCompactTimeline = async () => {};
  return { runtime, model, sessionId };
}
