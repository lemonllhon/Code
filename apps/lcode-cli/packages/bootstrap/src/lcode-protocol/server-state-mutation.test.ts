import assert from "node:assert/strict";
import test from "node:test";
import type { LCodeProtocolNotification } from "@lcode/shared";
import { emitLightweightProtocolStateMutation } from "./server-state-mutation.js";
import type {
  LCodeProtocolAgentServerContext,
  LCodeProtocolSessionRecord,
} from "./server-types.js";

function createFixture(options: { busy?: boolean; initialUpdatedAt?: number } = {}) {
  const notifications: LCodeProtocolNotification[] = [];
  let ensureModelCalls = 0;
  let messagesCalls = 0;
  const context = {
    notify: (notification: LCodeProtocolNotification) => {
      notifications.push(notification);
    },
  } as unknown as LCodeProtocolAgentServerContext;

  const record = {
    activeAbortController: options.busy ? new AbortController() : undefined,
    stateRevision: 4,
    updatedAt: options.initialUpdatedAt ?? 1000,
    workspace: { workspacePath: "/fixture", workspaceKey: "/fixture" },
    app: {
      sessionId: "sess_lightweight",
      getMode: () => "build",
      getModel: () => "provider/model-a",
      getThoughtLevel: () => "medium",
      getDefaultThoughtLevel: () => "medium",
      listThoughtLevels: () => ["low", "medium", "high"],
      listModels: () => [],
      getCurrentModelOption: () => ({
        contextWindow: 128_000,
        label: "Model A",
        ref: { modelId: "model-a", providerId: "provider" },
      }),
      runtime: {
        getProjection: async () => ({ contextWindow: 200_000 }),
        getSessionModelSelection: () => ({ modelId: "model-a", providerId: "provider" }),
      },
      sessionStore: {
        messages: async () => {
          messagesCalls += 1;
          throw new Error("lightweight state mutation must not read full session history");
        },
        getSession: async () => {
          throw new Error("lightweight state mutation must not read SQLite session row");
        },
      },
    },
  } as unknown as LCodeProtocolSessionRecord;

  const ensureModelAvailable = async () => {
    ensureModelCalls += 1;
  };

  return {
    context,
    record,
    notifications,
    ensureModelAvailable,
    getEnsureModelCalls: () => ensureModelCalls,
    getMessagesCalls: () => messagesCalls,
  };
}

test("emitLightweightProtocolStateMutation broadcasts settings without reading SQLite history", async () => {
  const fixture = createFixture({ busy: false, initialUpdatedAt: 1000 });
  await emitLightweightProtocolStateMutation(
    fixture.context,
    fixture.record,
    "conversation_rewound",
    fixture.ensureModelAvailable,
  );

  assert.equal(fixture.getMessagesCalls(), 0);
  assert.equal(fixture.getEnsureModelCalls(), 1);
  assert.equal(fixture.record.stateRevision, 5);
  assert.ok(fixture.record.updatedAt > 1000);
  assert.equal(fixture.notifications.length, 1);
  const notification = fixture.notifications[0]!;
  assert.equal(notification.method, "state.updated");
  const params = notification.params as {
    reason: string;
    revision: number;
    patch: {
      mode?: { current: string };
      model?: { available: Array<{ contextWindow?: number }> };
      thoughtLevel?: { current?: string };
    };
  };
  assert.equal(params.reason, "conversation_rewound");
  assert.equal(params.revision, 5);
  assert.equal(params.patch.mode?.current, "build");
  assert.equal(params.patch.model?.available[0]?.contextWindow, 200_000);
  assert.equal(params.patch.thoughtLevel?.current, "medium");
});

test("emitLightweightProtocolStateMutation skips ensureModelAvailable while busy and preserves updatedAt for config-only reasons", async () => {
  const fixture = createFixture({ busy: true, initialUpdatedAt: 2500 });
  await emitLightweightProtocolStateMutation(
    fixture.context,
    fixture.record,
    "model_changed",
    fixture.ensureModelAvailable,
  );

  assert.equal(fixture.getMessagesCalls(), 0);
  assert.equal(fixture.getEnsureModelCalls(), 0);
  assert.equal(fixture.record.stateRevision, 5);
  assert.equal(fixture.record.updatedAt, 2500);
  assert.equal(fixture.notifications.length, 1);
});
