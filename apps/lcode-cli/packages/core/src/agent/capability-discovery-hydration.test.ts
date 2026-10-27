import assert from "node:assert/strict";
import test from "node:test";
import type { MessageWithParts } from "@lcode/contracts";
import { MessageHistoryImpl } from "./message-history.js";
import { hydrateMessageHistoryFromSession } from "./session-history-hydrator.js";

const hint = {
  version: 1 as const,
  references: [{ name: "CronList", fingerprint: "a".repeat(64) }],
};
function messages(
  tool = "ToolSearch",
  metadata: unknown = { capabilityDiscovery: hint },
): MessageWithParts[] {
  return [
    {
      info: { id: "user-1", role: "user", time: { created: 1 } },
      parts: [{ id: "input", type: "text", text: "inspect" }],
    },
    {
      info: {
        id: "assistant-1",
        parentID: "user-1",
        role: "assistant",
        time: { created: 2, completed: 3 },
      },
      parts: [
        {
          id: "tool-part",
          type: "tool",
          tool,
          callID: "discovery-1",
          state: {
            status: "completed",
            input: {},
            output: "display text is not authority",
            metadata,
            time: { start: 2, end: 3 },
          },
        },
      ],
    },
  ] as unknown as MessageWithParts[];
}
test("cold hydration restores typed completed discovery hints without changing model output", async () => {
  const history = new MessageHistoryImpl();
  await hydrateMessageHistoryFromSession({ messages: messages(), history });
  const entries = history.toRuntimeEntries();
  assert.equal(entries[0]?.metadata?.source, "real_user");
  const result = entries.at(-1)!;
  assert.deepEqual(result.metadata?.capabilityDiscovery, hint);
  result.metadata!.capabilityDiscovery!.references[0]!.name = "changed-copy";
  assert.deepEqual(
    history.borrowReadOnlyRuntimeEntries().at(-1)?.metadata?.capabilityDiscovery,
    hint,
  );
  assert.equal(
    result.kind !== "attachment" && result.message.content,
    "display text is not authority",
  );
});
test("old, malformed, error, foreign-tool and cut-branch hints never become restore authority", async () => {
  const variants = [
    messages("Read"),
    messages("ToolSearch", {}),
    messages("ToolSearch", { capabilityDiscovery: { ...hint, extra: true } }),
  ];
  const failed = messages();
  (failed[1]!.parts[0] as unknown as { state: unknown }).state = {
    status: "error",
    input: {},
    error: "failed",
    metadata: { capabilityDiscovery: hint },
    time: { start: 2, end: 3 },
  };
  variants.push(failed);
  for (const input of variants) {
    const history = new MessageHistoryImpl();
    await hydrateMessageHistoryFromSession({ messages: input, history });
    assert.ok(history.toRuntimeEntries().every((entry) => !entry.metadata?.capabilityDiscovery));
  }
  const history = new MessageHistoryImpl();
  await hydrateMessageHistoryFromSession({
    messages: messages(),
    history,
    branchCutAfterMessageId: "assistant-1" as never,
    rewindTargetMessageId: "assistant-1" as never,
    rewindKeptMessageIds: ["user-1" as never],
  });
  assert.ok(history.toRuntimeEntries().every((entry) => !entry.metadata?.capabilityDiscovery));
});

test("cold hydration preserves all ten workflow references independently of the displayed match limit", async () => {
  const references = [
    "CreateWorkflow",
    "AmendWorkflow",
    "SaveWorkflow",
    "EvalWorkflowSnippet",
    "ListWorkflowRuns",
    "GetWorkflowRun",
    "ResumeWorkflowRun",
    "ResolveWorkflowQuestion",
    "ListSavedWorkflows",
    "ListModels",
  ].map((name) => ({ name, fingerprint: "a".repeat(64) }));
  const history = new MessageHistoryImpl();
  await hydrateMessageHistoryFromSession({
    messages: messages("ToolSearch", { capabilityDiscovery: { version: 1, references } }),
    history,
  });
  assert.deepEqual(
    history.toRuntimeEntries().at(-1)?.metadata?.capabilityDiscovery?.references,
    references,
  );
});
