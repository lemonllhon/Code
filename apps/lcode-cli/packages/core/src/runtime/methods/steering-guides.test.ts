import assert from "node:assert/strict";
import test from "node:test";
import { createTraceId, createTurnId, type PendingTurnInput } from "@lcode/contracts";
import { MessageHistoryImpl } from "../../agent/message-history.js";
import { countCompactPreservedRuntimeMessages } from "../helpers/compact-preservation.js";
import { privacyHistoryEndIndex } from "../helpers/provider-entry-origins.js";
import { buildProviderRequestMessages } from "../helpers/provider-request-messages.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { ActiveTurnSteeringState } from "../types.js";
import { drainPendingInput } from "./steering-guides.js";

const guides: Record<string, Partial<PendingTurnInput>> = {
  mailbox: {},
  approval: { source: "plan_approval_feedback" },
  attachment: {
    inputPresentation: "user_steer",
    attachments: [{ type: "url", content: "https://example.invalid/guide" }],
  },
};

for (const [name, guide] of Object.entries(guides)) {
  test(`inline ${name} without presentation stays in its turn and keeps its user semantics`, async () => {
    const traceContext = { traceId: createTraceId() };
    const turnId = createTurnId();
    const activeTurn: ActiveTurnSteeringState = {
      kind: "regular",
      goalStateChangeReminderDeferralOpen: false,
      pendingInputs: [
        {
          id: name,
          input: "Additional details",
          delivery: "guide",
          queuedAt: new Date(),
          traceId: traceContext.traceId,
          turnId,
          ...guide,
        },
      ],
      steerable: true,
      traceContext,
      turnId,
    };
    const messageHistory = new MessageHistoryImpl();
    messageHistory.init("System prompt");
    messageHistory.addUser("Current task");
    messageHistory.addAssistant("Still in progress");
    const saved: unknown[][] = [];
    const runtime = {
      activeTurn,
      messageHistory,
      pendingInputReservations: new Set(),
      persistUserPrompt: async (...args: unknown[]) => {
        saved.push(args);
      },
      createEvent: (type: unknown, payload: unknown) => ({ type, payload }),
      appendEvent: async () => {},
    } as unknown as AgentRuntimeInternal;
    const drained = await drainPendingInput.call(runtime, { activeTurn, events: [], traceContext });
    assert.equal(drained?.runtimeEntries.length, 1);
    assert.equal(saved.length, 1);
    assert.doesNotMatch(JSON.stringify(saved), /inlineGuide/);
    const entries = messageHistory.toRuntimeEntries();
    assert.deepEqual(entries.at(-1)?.metadata, { source: "real_user" });
    assert.equal(countCompactPreservedRuntimeMessages(entries), 3);
    for (const useMidConversationSystem of [true, false]) {
      const projected = buildProviderRequestMessages({ entries, useMidConversationSystem });
      assert.equal(projected.diagnostics.latestRealUserMessageIndex, 3);
      assert.equal(privacyHistoryEndIndex(projected), 1);
      assert.doesNotMatch(JSON.stringify(projected.messages), /inlineGuide/);
      if (guide.attachments)
        assert.match(JSON.stringify(projected.messages.at(-1)), /resource_link/);
    }
    messageHistory.addUser("New task");
    assert.equal(
      privacyHistoryEndIndex(
        buildProviderRequestMessages({ entries: messageHistory.toRuntimeEntries() }),
      ),
      4,
    );
  });
}
