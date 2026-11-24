import assert from "node:assert/strict";
import test from "node:test";
import {
  cloneMessageForFork,
  clonePartForFork,
  type MessageWithParts,
  type SessionId,
  type MessageId,
} from "@lcode/contracts";
import { MessageHistoryImpl } from "../../agent/message-history.js";
import { hydrateMessageHistoryFromSession } from "../../agent/session-history-hydrator.js";
import { buildProviderRequestMessages } from "./provider-request-messages.js";
import { buildCompactSummaryRequestMessages } from "../methods/compact-active-helpers.js";
import { buildCompactPrompt } from "../../compact/prompt.js";

const prose =
  "Earlier assistant commentary describes a synthetic old observation, not an independently confirmed current task result. "
    .repeat(5)
    .trim();
const legacyHeading = "Historical assistant reply:";
const session = "sess_recovery_fixture" as SessionId;
function fixtures(): MessageWithParts[] {
  return [
    {
      info: { id: "user-1", sessionID: session, role: "user", time: { created: 1 } },
      parts: [
        { id: "input", type: "text", text: "Keep model-old as the fixture service default." },
      ],
    },
    ...[1, 2].map((i) => ({
      info: {
        id: `assistant-${i}`,
        sessionID: session,
        role: "assistant",
        time: { created: i + 1, completed: i + 2 },
      },
      parts: [
        {
          id: `reason-${i}`,
          type: "reasoning",
          text: "fixture reasoning",
          metadata: { fixture: { signature: "opaque-proof" } },
        },
        { id: `text-${i}`, type: "text", text: `${legacyHeading}\n\n${prose}` },
        {
          id: `tool-${i}`,
          type: "tool",
          tool: "Read",
          callID: `call-${i}`,
          state: {
            status: "completed",
            input: { path: `fixture-${i}` },
            output: `Evidence ${i}`,
            time: { start: i + 1, end: i + 2 },
          },
        },
      ],
    })),
  ] as unknown as MessageWithParts[];
}

test("cold restore, fork and rewind rebuild only the selected branch's request-local history", async () => {
  const source = fixtures();
  const before = structuredClone(source);
  const childSession = "sess_recovery_child" as SessionId;
  const messageIdMap = new Map(source.map((m) => [m.info.id, `${m.info.id}-child` as MessageId]));
  const child = source.map((m) => {
    const options = {
      forkedSessionId: childSession,
      nextMessageId: messageIdMap.get(m.info.id)!,
      messageIdMap,
    };
    return {
      info: cloneMessageForFork(m.info, options),
      parts: m.parts.map((p) => clonePartForFork(p, options)),
    };
  });
  for (const records of [source, child]) {
    const history = new MessageHistoryImpl();
    await hydrateMessageHistoryFromSession({ history, messages: records });
    const canonical = history.borrowReadOnlyRuntimeEntries();
    const frozen = structuredClone(canonical);
    const projected = buildProviderRequestMessages({ entries: canonical });
    assert.equal(projected.diagnostics.assistantHistory.foldedParagraphCount, 1);
    assert.equal(JSON.stringify(projected.messages).split(legacyHeading).length - 1, 2);
    assert.ok(
      JSON.stringify(projected.messages).includes("Keep model-old as the fixture service default."),
    );
    assert.deepEqual(canonical, frozen);
    const summary = buildCompactSummaryRequestMessages(canonical, buildCompactPrompt(undefined));
    assert.equal(JSON.stringify(summary).split(legacyHeading).length - 1, 2);
    assert.match(JSON.stringify(summary), /Prior assistant paragraph/);
    assert.match(JSON.stringify(summary), /Retained assistant paragraph #/);
    assert.match(JSON.stringify(summary), /Evidence 2/);
    const rewind = new MessageHistoryImpl();
    await hydrateMessageHistoryFromSession({
      history: rewind,
      messages: records,
      branchCutAfterMessageId: records.at(-1)!.info.id,
      rewindTargetMessageId: records[2]!.info.id,
      rewindKeptMessageIds: records.slice(0, 2).map((m) => m.info.id),
    });
    const rewound = buildProviderRequestMessages({
      entries: rewind.borrowReadOnlyRuntimeEntries(),
    });
    assert.equal(rewound.diagnostics.assistantHistory.foldedParagraphCount, 0);
    assert.equal(JSON.stringify(rewound.messages).split(legacyHeading).length - 1, 1);
    assert.doesNotMatch(JSON.stringify(rewound.messages), /Evidence 2/);
  }
  assert.deepEqual(source, before);
});
