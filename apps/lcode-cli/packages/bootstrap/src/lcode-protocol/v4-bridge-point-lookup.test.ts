import assert from "node:assert/strict";
import test from "node:test";
import type {
  MessageId,
  MessageInfo,
  MessageWithParts,
  SessionId,
  SessionStorePort,
} from "@lcode/contracts";
import { createV4QueryHost } from "./v4-bridge-query-host.js";
import { createV4ForkHost } from "./v4-bridge-fork-host.js";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";

const sessionId = "sess-point-lookup" as SessionId;
const userMsgId = "msg-user-1" as MessageId;
const assistantMsgId = "msg-asst-1" as MessageId;

function buildMessages(): MessageWithParts[] {
  const userInfo: MessageInfo = {
    id: userMsgId,
    sessionID: sessionId,
    role: "user",
    time: { created: 1000 },
    anchor: { turnId: "turn-1" },
    modelSelection: { providerId: "openai", modelId: "gpt-5" },
  } as MessageInfo;
  const assistantInfo: MessageInfo = {
    id: assistantMsgId,
    sessionID: sessionId,
    role: "assistant",
    parentID: userMsgId,
    providerId: "openai",
    modelId: "gpt-5",
    mode: "build",
    time: { created: 1010, completed: 1020 },
    anchor: {
      turnId: "turn-1",
      productTurnId: "pt-1",
      boundaryMessageId: assistantMsgId,
      orderedMessageIds: [userMsgId, assistantMsgId],
      goalBoundary: { kind: "none" },
    },
  } as MessageInfo;
  return [
    {
      info: userInfo,
      parts: [
        {
          id: "part-1",
          sessionID: sessionId,
          messageID: userMsgId,
          type: "text",
          text: "hello retry prompt",
        },
      ],
    } as MessageWithParts,
    {
      info: assistantInfo,
      parts: [
        {
          id: "part-2",
          sessionID: sessionId,
          messageID: assistantMsgId,
          type: "text",
          text: "assistant answer",
        },
      ],
    } as MessageWithParts,
  ];
}

function createPointLookupStore(messages: MessageWithParts[]) {
  const byId = new Map(messages.map((m) => [m.info.id, m]));
  let fullScanCalls = 0;
  let infoCalls = 0;
  let pointCalls = 0;
  let batchCalls = 0;

  const store = {
    messages: async () => {
      fullScanCalls += 1;
      throw new Error("unexpected full sessionStore.messages() scan");
    },
    messageInfos: async () => {
      infoCalls += 1;
      return messages.map((m) => m.info);
    },
    messageWithParts: async ({ messageID }: { sessionID: SessionId; messageID: MessageId }) => {
      pointCalls += 1;
      return byId.get(messageID) ?? null;
    },
    messagesByIds: async ({ messageIDs }: { sessionID: SessionId; messageIDs: MessageId[] }) => {
      batchCalls += 1;
      return messageIDs.map((id) => byId.get(id)).filter((m): m is MessageWithParts => Boolean(m));
    },
    readTarget: async () => null,
    sessionEntries: async () => [],
    saveMessage: async () => {},
  } as unknown as SessionStorePort;

  return {
    store,
    counts: () => ({ fullScanCalls, infoCalls, pointCalls, batchCalls }),
  };
}

test("v4-bridge-query-host 热路径使用主键点查与元数据索引，零次全表扫描 store.messages()", async () => {
  const messages = buildMessages();
  const { store, counts } = createPointLookupStore(messages);

  const context = {
    deps: { sessionStore: store },
    sessions: new Map(),
    v4Gateway: {
      getTurnIdForRow: () => "turn-1",
      resolveStableForkCandidate: () => ({
        ok: true,
        candidate: {
          productTurnId: "pt-1",
          transcriptTurnId: "turn-1",
          boundaryMessageId: assistantMsgId,
          startMessageId: userMsgId,
        },
      }),
    },
  } as unknown as LCodeProtocolAgentServerContext;

  const queryHost = createV4QueryHost(context);

  // 1. retryTurn：通过 messageWithParts 两次主键点查拿到原用户文本
  const prompt = await queryHost.resolveTurnUserPrompt!(sessionId, assistantMsgId);
  assert.equal(prompt, "hello retry prompt");

  // 2. resolveUserMessageIdForRow：通过 messageInfos + messagesByIds 仅加载候选 user 消息
  const resolvedUserId = await queryHost.resolveUserMessageIdForRow!(sessionId, 1);
  assert.equal(resolvedUserId, userMsgId);

  // 3. resolveStableForkTarget：已落锚点场景仅需 messageInfos，零 part 解码
  const forkTarget = await queryHost.resolveStableForkTarget!(sessionId, 1);
  assert.equal(forkTarget.ok, true);
  if (forkTarget.ok) {
    assert.equal(forkTarget.target.boundaryMessageId, assistantMsgId);
    assert.deepEqual(forkTarget.target.orderedMessageIds, [userMsgId, assistantMsgId]);
  }

  assert.equal(counts().fullScanCalls, 0);
  assert.equal(counts().pointCalls, 2);
  assert.equal(counts().infoCalls, 2);
  assert.equal(counts().batchCalls, 1);
});

test("v4-bridge-fork-host 分叉边界与编辑前分叉使用单条主键点查，零次全表扫描 store.messages()", async () => {
  const messages = buildMessages();
  const { store, counts } = createPointLookupStore(messages);
  let stableForkCalled = false;

  const record = {
    traceContext: { traceId: "trace-1" },
    eventStore: { getEvents: async () => [] },
    app: {
      getMode: () => "build",
      runtime: {
        getSessionModelSelection: () => ({ providerId: "openai", modelId: "gpt-5" }),
        forkStableConversationAtMessage: async () => {
          stableForkCalled = true;
          throw new Error("stop-after-boundary-lookup");
        },
      },
    },
  };

  const context = {
    deps: { sessionStore: store },
    sessions: new Map([[sessionId, record]]),
    v4Gateway: {
      resolveRowActionTarget: () => null,
    },
  } as unknown as LCodeProtocolAgentServerContext;

  const forkHost = createV4ForkHost(context);

  // 1. forkStableConversation：在进入 runtime 前用单条 messageWithParts 校验 boundary
  await assert.rejects(
    forkHost.forkStableConversation!(sessionId, {
      commandResultType: "forkAssistant",
      sourceCommandId: "cmd-1",
      revisionAtDecision: 1,
      goalBoundary: { kind: "none" },
      target: {
        productTurnId: "pt-1",
        transcriptTurnId: "turn-1",
        boundaryMessageId: assistantMsgId,
        orderedMessageIds: [userMsgId, assistantMsgId],
      },
    }),
    /stop-after-boundary-lookup/,
  );
  assert.equal(stableForkCalled, true);

  // 2. forkConversationBeforeInput：用单条 messageWithParts 校验 targetMessage（故意传非 user 触发早停）
  await assert.rejects(
    forkHost.forkConversationBeforeInput!(sessionId, {
      editTarget: { transcriptMessageId: assistantMsgId } as never,
      envelope: {} as never,
      admission: {} as never,
    }),
    /guard\.latestQueryEditOnly/,
  );

  assert.equal(counts().fullScanCalls, 0);
  assert.equal(counts().pointCalls, 2);
});
