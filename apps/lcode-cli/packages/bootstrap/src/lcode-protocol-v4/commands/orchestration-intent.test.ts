import assert from "node:assert/strict";
import test from "node:test";
import { queueItemSchema, type CommandEnvelope } from "@lcode/shared/lcode-protocol-v4";
import { resolveInputCommandForAdmission } from "../../lcode-protocol/v4-bridge-admission-input.js";
import {
  inputIntentMetadataFromQueueItem,
  inputIntentMetadataFromCanonical,
} from "./input-intent.js";
import { inputIntentOfMessage } from "../transcript-hydration-input.js";

const plan = {
  mode: "steps",
  stages: [
    [
      {
        id: "code",
        kind: "agent",
        task: "implement",
        selection: { providerId: "other", modelId: "worker" },
      },
    ],
  ],
};
for (const type of ["createSession", "sendText"] as const) {
  test(
    type +
      " preserves the assignment snapshot in the admission ledger, queue promotion, replay and explicit rerun",
    () => {
      const input = { text: "build", orchestration: plan };
      const envelope = {
        type,
        commandId: "cmd",
        sessionId: "s",
        clientId: "web",
        payload: type === "createSession" ? { workspaceId: "w", firstInput: input } : input,
      } as CommandEnvelope;
      const admission = resolveInputCommandForAdmission(envelope, "s", () => null);
      assert.deepEqual(admission?.orchestration, plan);
      const item = queueItemSchema.parse({
        ...admission,
        sourceCommandId: "cmd",
        queueItemId: "q",
        clientId: "web",
        delivery: { requested: "guide", admitted: "queue" },
        order: { admissionSeq: 2 },
        admittedAt: 1,
        steer: { state: "notRequested" },
        dispatch: { state: "queued" },
      });
      const promoted = inputIntentMetadataFromQueueItem(item, "build");
      assert.deepEqual(promoted.orchestration, plan);
      const restored = inputIntentOfMessage({
        info: { role: "user", metadata: { conversationInputIntent: item } },
      } as unknown as Parameters<typeof inputIntentOfMessage>[0]);
      assert.deepEqual(restored?.orchestration, plan);
      const rerun = inputIntentMetadataFromCanonical(
        { ...envelope, commandId: "retry" },
        { ...promoted, kind: "sendText", text: "build" },
      );
      assert.deepEqual(rerun.orchestration, plan);
    },
  );
}
