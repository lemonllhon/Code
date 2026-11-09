import assert from "node:assert/strict";
import test from "node:test";
import { CompactTrigger } from "@lcode/contracts";
import { MessageHistoryImpl, type RuntimeMessageEntry } from "../../agent/message-history.js";
import { selectCompactEntries } from "./compact-selection.js";
import { buildPostCompactRuntimeEntries } from "./compact.js";

function addRound(history: MessageHistoryImpl, id: string, bytes: number) {
  history.addAssistant("inspect", [{ id, name: "Read", input: { file_path: `${id}.ts` } }]);
  history.addToolResult(id, "Read", id + ":" + "x".repeat(bytes), true);
}
function toolIds(entries: readonly RuntimeMessageEntry[]) {
  return entries.flatMap((e) =>
    e.kind !== "attachment" && e.message.role === "tool" ? [e.message.toolCallId] : [],
  );
}

test("successive compactions rotate two recent tool rounds without accumulating previous tails", () => {
  const history = new MessageHistoryImpl();
  history.addUser("retain the requirement");
  for (let i = 0; i < 5; i++) addRound(history, `old-${i}`, 2000);
  const sizes: number[] = [];
  for (let i = 0; i < 4; i++) {
    addRound(history, `new-${i}`, 2000);
    const entries = history.borrowReadOnlyRuntimeEntries();
    const selected = selectCompactEntries({ entries, trigger: CompactTrigger.Auto });
    assert.equal(selected.groupsPreserved, 2);
    const expected = [i ? `new-${i - 1}` : "old-4", `new-${i}`];
    assert.deepEqual(toolIds(selected.preservedEntries), expected);
    const post = buildPostCompactRuntimeEntries(
      entries,
      {
        message: { role: "user", content: "summary" },
        metadata: { source: "legacy_synthetic", compactProvenance: "summary" },
      },
      { preservedEntries: selected.preservedEntries },
    );
    assert.deepEqual(toolIds(post), expected);
    sizes.push(JSON.stringify(post).length);
    history.replaceMessages(post);
  }
  assert.ok(
    Math.max(...sizes) - Math.min(...sizes) < 100,
    "fixed-size rounds do not grow with compaction count",
  );
});

test("preserved characters can grow when the latest two complete tool rounds get larger", () => {
  const history = new MessageHistoryImpl();
  history.addUser("requirement");
  for (let i = 0; i < 5; i++) addRound(history, `old-${i}`, 1000);
  const sizes: number[] = [];
  for (let i = 0; i < 3; i++) {
    // 同一轮可包含多份完整文件；按轮数保护并不是固定字节预算。
    addRound(history, `large-${i}`, (i + 1) * 10000);
    const entries = history.borrowReadOnlyRuntimeEntries();
    const selected = selectCompactEntries({ entries, trigger: CompactTrigger.Auto });
    assert.equal(toolIds(selected.preservedEntries).length, 2);
    sizes.push(JSON.stringify(selected.preservedEntries).length);
    history.replaceMessages(
      buildPostCompactRuntimeEntries(
        entries,
        {
          message: { role: "user", content: "summary" },
          metadata: { source: "legacy_synthetic", compactProvenance: "summary" },
        },
        { preservedEntries: selected.preservedEntries },
      ),
    );
  }
  assert.ok(sizes[0]! < sizes[1]! && sizes[1]! < sizes[2]!);
});
