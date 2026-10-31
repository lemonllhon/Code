import assert from "node:assert/strict";
import test from "node:test";
import {
  SESSION_ENTRY_MODEL_SELECTION,
  SessionEventType,
  type MessageWithParts,
} from "@lcode/contracts";
import { childHistoryFixture } from "./child-history-readonly.fixture.js";
import { createV4HydrationHost } from "./v4-bridge-hydration.js";
import { ConversationV4Gateway } from "../lcode-protocol-v4/v4-gateway.js";

const PARENT_BUILD = "Inherited build notification";
const PARENT_REVIEW = "Inherited review notification";
const OWN_JOB = "Side conversation job notification";
function notification(
  sessionId: string,
  id: string,
  title: string,
  inherited: boolean,
): MessageWithParts {
  return {
    info: {
      id,
      sessionID: sessionId,
      role: "user",
      agent: "fixture",
      time: { created: 1 },
      synthetic: true,
      source: "background_task",
      visibility: "model-only",
      semantics: {
        origin: "agent_runtime",
        kind: "background_notification",
        uiVisibility: "hidden",
        providerVisibility: "visible",
        transcriptVisibility: "hidden",
      },
      metadata: {
        ...(inherited ? { forkOrigin: { sessionId: "parent", messageId: id } } : {}),
        originMeta: { backgroundSource: "bash", workId: id, title },
      },
    },
    parts: [
      {
        id: `${id}-text`,
        sessionID: sessionId,
        messageID: id,
        type: "text",
        text: `<task-notification>${title}</task-notification>`,
        synthetic: true,
      },
    ],
  } as unknown as MessageWithParts;
}
function fixture(own = false) {
  const f = childHistoryFixture();
  f.stored.taskType = "selection_side_chat";
  f.store.sessionEntries = async () => [
    {
      id: "child-model",
      sessionID: f.sessionId,
      type: SESSION_ENTRY_MODEL_SELECTION,
      time: { created: 1, updated: 1 },
      data: { providerId: "fixture", modelId: "child-B" },
    },
  ];
  const ownHistory = [...f.messages];
  const workflow = notification(
    f.sessionId,
    "inherited-workflow",
    "Inherited workflow launch",
    true,
  );
  if (workflow.info.role === "user") {
    workflow.info.source = "workflow_launch";
    workflow.info.metadata!.workflowLaunch = {
      runId: "parent-run",
      toolCallId: "parent-launch",
      name: "Inherited workflow",
    };
  }
  const modelChange = notification(f.sessionId, "inherited-model", "Inherited model change", true);
  modelChange.parts = [
    {
      id: "inherited-model-part",
      type: "timeline",
      timelineType: "model_change",
      toModel: { providerId: "fixture", modelId: "parent-other" },
    } as never,
  ];
  const boundary = notification(
    f.sessionId,
    "child-boundary",
    "Child model context boundary",
    false,
  );
  if (boundary.info.role === "user") {
    boundary.info.source = "selection_side_chat";
    boundary.info.modelSelection = { providerId: "fixture", modelId: "child-B" };
  }
  boundary.parts = [
    { ...boundary.parts[0]!, type: "text", text: "Child context boundary" } as never,
  ];
  f.messages.splice(
    0,
    f.messages.length,
    notification(f.sessionId, "inherited-build", PARENT_BUILD, true),
    notification(f.sessionId, "inherited-review", PARENT_REVIEW, true),
    workflow,
    modelChange,
    boundary,
    ...(own ? [...ownHistory, notification(f.sessionId, "own-job", OWN_JOB, false)] : []),
  );
  return f;
}

function gatewayFor(f: ReturnType<typeof fixture>) {
  // 此处模拟已存在的 child attachment，只重建投影；父 runtime 不在线，不启动另一套 Agent。
  return new ConversationV4Gateway({
    sessionExists: (id) => id === f.sessionId,
    emitWireFrame: () => {},
    executeCommand: async () => undefined,
    ...createV4HydrationHost(f.context, undefined),
  });
}

test("selection side hydration excludes inherited control facts even when resume reuses complete model messages", async () => {
  const f = fixture();
  const original = structuredClone(f.messages);
  const loaded = await createV4HydrationHost(f.context, undefined).loadPersistedEvents!(
    f.sessionId,
    f.messages,
  );
  assert.equal(
    loaded.events.some((event) => event.type === SessionEventType.TurnStarted),
    false,
  );
  assert.equal(JSON.stringify(loaded.events).includes(PARENT_BUILD), false);
  assert.equal(JSON.stringify(loaded.events).includes("parent-other"), false);
  assert.equal(loaded.configSeed?.modelSelection?.modelId, "child-B");
  assert.deepEqual(f.messages, original, "UI projection must not rewrite model history");
  assert.equal(f.appCreations(), 0);
});

for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(`${clientMode} cold side conversation has no inherited rows before its first input`, async () => {
    const f = fixture();
    const gateway = gatewayFor(f);
    try {
      const result = await gateway.rowsRange({ sessionId: f.sessionId, limit: 50, clientMode });
      assert.equal(result.rows.length, 0);
      assert.equal(f.appCreations(), 0);
    } finally {
      gateway.dispose();
    }
  });
  test(`${clientMode} keeps its own input, answer and notification while hiding inherited titles`, async () => {
    const f = fixture(true);
    const gateway = gatewayFor(f);
    try {
      const result = await gateway.rowsRange({ sessionId: f.sessionId, limit: 50, clientMode });
      const rendered = JSON.stringify(result.rows);
      assert.ok(rendered.includes("history input"));
      assert.ok(rendered.includes("saved child reply"));
      assert.ok(rendered.includes(OWN_JOB));
      assert.equal(rendered.includes(PARENT_BUILD), false);
      assert.equal(rendered.includes(PARENT_REVIEW), false);
      assert.equal(rendered.includes("Inherited workflow"), false);
      assert.equal(f.appCreations(), 0);
    } finally {
      gateway.dispose();
    }
  });
}

test("ordinary fork hydration retains inherited notification history", async () => {
  const f = fixture();
  f.stored.taskType = "interactive";
  const loaded = await createV4HydrationHost(f.context, undefined).loadPersistedEvents!(
    f.sessionId,
  );
  assert.ok(loaded.events.some((event) => event.type === SessionEventType.TurnStarted));
  assert.ok(JSON.stringify(loaded.events).includes(PARENT_BUILD));
});
