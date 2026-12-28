import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  createRuntimeUserEntry,
  createRuntimeAssistantEntry,
  systemReminderAttachmentEntry,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import { createRecallHarness } from "../../memory/recall/recall.test-support.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { prepareProjectMemoryRecallForTurn } from "./turn-project-memory-recall.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { executeTurnCommand } from "./turn.js";

const query = "请按审查结果修订报告，列出测试失败记录";
const prior = "审查 SSE 服务的测试报告";
const user = (text: string) => createRuntimeUserEntry(text, { source: "real_user" });

test("a previous command expansion never provides a topic as if typed by the user", async () => {
  const { runtime } = createMockRuntime();
  await executeTurnCommand.call(runtime, prior, undefined, { displayInput: "/mock-command" });
  const entries = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
  assert.ok(entries.some((e) => e.kind !== "attachment" && e.message.content === prior));
  assert.deepEqual(await selected([...entries, user(query)]), await selected([user(query)]));
});

async function selected(entries: RuntimeMessageEntry[]) {
  const root = resolve("test-notes");
  const { fileSystem } = createRecallHarness(
    new Map([
      [join(root, "sse.md"), { content: "测试报告列出失败记录。" }],
      [join(root, "launch.md"), { content: "审查结果记录。修订报告时列出测试失败记录。" }],
    ]),
  );
  const runtime = {
    fileSystemPort: fileSystem,
    memoryRoot: root,
  } as unknown as AgentRuntimeInternal;
  const state = {
    modelStepCount: 0,
    turnRecallQuery: query,
    turnRequestState: { entries },
    turnAbortSignal: new AbortController().signal,
  } as RegularTurnLoopState;
  const result = await prepareProjectMemoryRecallForTurn(runtime, state);
  assert.equal(state.turnRecallQuery, query);
  return result.recalledItems?.map((item) => item.filename);
}

test("only previous real user messages can disambiguate a follow-up in the current conversation", async () => {
  const baseline = await selected([user(query)]);
  assert.ok(baseline?.includes("launch.md"));
  assert.deepEqual(
    await selected([
      user(prior),
      createRuntimeAssistantEntry("Review FTP"),
      systemReminderAttachmentEntry("memory_recall", "FTP"),
      user(query),
    ]),
    ["sse.md"],
  );
  for (const entries of [
    [createRuntimeAssistantEntry(prior), user(query)],
    [systemReminderAttachmentEntry("memory_recall", prior), user(query)],
    [createRuntimeUserEntry(prior, { source: "legacy_synthetic" }), user(query)],
    [
      createRuntimeUserEntry(prior, { source: "real_user", compactProvenance: "summary" }),
      user(query),
    ],
    [user(prior), user("unrelated request"), user(query)],
    [user(prior), user("other input")],
    [user("/learn " + prior), user(query)],
    [user(prior), user("/memory"), user(query)],
  ])
    assert.deepEqual(await selected(entries), baseline);
});
