import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { setImmediate as yieldTask } from "node:timers/promises";
import { createReadFileStateKey } from "../../tool/read-file-state.js";
import type { ReadFileStateEntry, ReadFileStateMap } from "../../tool/types.js";
import type { RuntimeTurnFileChangeMap } from "../types.js";
import {
  buildTurnFileChangeSummary,
  prepareTurnFileStat,
  recordTurnFileChange,
} from "./turn-file-changes.js";
import { prepareTurnWaitFiles } from "./turn-wait-files.js";

const path = resolve("fixture", "source.ts");
const beforeContent = "export const oldValue = 1;\n";
const afterContent = "export const value = 2;\nexport const other = 3;\n";
const signal = new AbortController().signal;

function fixture() {
  const currentTurnFileChanges: RuntimeTurnFileChangeMap = new Map();
  const readFileState: ReadFileStateMap = new Map();
  function read(file: string, input: Partial<ReadFileStateEntry> = {}) {
    readFileState.set(createReadFileStateKey(file, 1, undefined), {
      content: afterContent,
      path: file,
      readAt: new Date(1),
      sourceTool: "Read",
      isPartialView: false,
      ...input,
    });
  }
  function edit(file: string, content = afterContent) {
    recordTurnFileChange(currentTurnFileChanges, {
      path: file,
      beforeContent,
      afterContent: content,
      structuredPatch: [],
      toolName: "Edit",
    });
    read(file, { content, sourceTool: "Edit" });
  }
  return { currentTurnFileChanges, readFileState, read, edit };
}

test("exhausted speculative diff budgets are not repeated or mistaken for zero changes", (t) => {
  const runtime = fixture();
  runtime.edit(path);
  const entry = runtime.currentTurnFileChanges.get(path)!;
  // 仅在同步调用内推进 diff 使用的时钟，确定性覆盖超时与终态回退。
  let clock = 0;
  const timer = t.mock.method(Date, "now", () => (clock += 60_000));
  try {
    assert.equal(prepareTurnFileStat(entry), undefined);
  } finally {
    timer.mock.restore();
  }
  assert.equal(prepareTurnFileStat(entry), undefined);
  assert.equal(buildTurnFileChangeSummary(runtime.currentTurnFileChanges)?.additions, 2);
  runtime.edit(path, beforeContent);
  assert.deepEqual(prepareTurnFileStat(entry), { additions: 0, deletions: 0 });
});

test("waiting reuses exact file deltas and existing Git evidence, then invalidates rewritten files", async (t) => {
  const runtime = fixture();
  runtime.edit(path);
  const other = resolve("fixture", "other.ts");
  runtime.currentTurnFileChanges.set(other, {
    path: other,
    beforeContent: null,
    fallbackAdditions: 6,
    fallbackDeletions: 7,
    provenance: "git_turn_diff",
    toolNames: new Set(["Bash"]),
    writeCount: 1,
  });
  const cold = buildTurnFileChangeSummary(runtime.currentTurnFileChanges);
  const expected = { changedFiles: 2, additions: 8, deletions: 8, outlines: 1 };
  assert.deepEqual(await prepareTurnWaitFiles(runtime, signal, [path]), expected);
  assert.deepEqual(await prepareTurnWaitFiles(runtime, signal), expected);
  const timer = t.mock.method(Date, "now");
  try {
    assert.deepEqual(buildTurnFileChangeSummary(runtime.currentTurnFileChanges), cold);
    assert.equal(timer.mock.callCount(), 0);
  } finally {
    timer.mock.restore();
  }
  const git = runtime.currentTurnFileChanges.get(other)!;
  git.fallbackAdditions += 1;
  git.writeCount++;
  // 两批 Git 的累计数不一定等于最终净增减。
  assert.deepEqual(await prepareTurnWaitFiles(runtime, signal), { changedFiles: 2, outlines: 1 });
  runtime.edit(path, beforeContent);
  const final = buildTurnFileChangeSummary(runtime.currentTurnFileChanges);
  assert.equal(final?.additions, 7);
  assert.equal(final?.deletions, 7);
  assert.deepEqual(await prepareTurnWaitFiles(runtime, signal), {
    changedFiles: 2,
    outlines: 1,
  });
});

test("a later shell edit invalidates the built-in snapshot for waiting statistics and outlines", async () => {
  for (const shell of ["Bash", "BashBatch"]) {
    const runtime = fixture();
    runtime.edit(path);
    assert.equal((await prepareTurnWaitFiles(runtime, signal)).additions, 2);
    runtime.currentTurnFileChanges.get(path)!.toolNames.add(shell);
    assert.deepEqual(await prepareTurnWaitFiles(runtime, signal), { changedFiles: 1 });
  }
});

test("only current, complete, authorized snapshots of this turn can prepare outlines", async () => {
  const runtime = fixture();
  const other = resolve("fixture", "other.ts");
  runtime.read(path);
  runtime.read(other);
  assert.deepEqual(await prepareTurnWaitFiles(runtime, signal), {});
  assert.deepEqual(await prepareTurnWaitFiles(runtime, signal, [path, path]), { outlines: 1 });
  for (const invalid of [
    { isPartialView: true },
    { limit: 10 },
    { offset: 2 },
    { needsContentReplay: true },
    { sourceTool: "Bash" as const },
    { content: "a".repeat(4_096) },
    // 嵌套或未闭合声明可能逐个扫描到尾行，即使文件总长度和单行都不越界。
    { content: ("export class X {".padEnd(124, "a") + "\n").repeat(120) },
  ]) {
    runtime.read(path, invalid);
    assert.deepEqual(await prepareTurnWaitFiles(runtime, signal, [path]), {});
  }
  runtime.edit(path);
  runtime.read(path, { content: beforeContent });
  assert.deepEqual(await prepareTurnWaitFiles(runtime, signal), {
    changedFiles: 1,
    additions: 2,
    deletions: 1,
  });
});

test("an oversized file does not cancel reusable work for other small changes", async (t) => {
  const runtime = fixture();
  const large = resolve("fixture", "large.ts");
  runtime.edit(large, "a".repeat(20000));
  runtime.edit(path);
  assert.deepEqual(await prepareTurnWaitFiles(runtime, signal), { changedFiles: 2, outlines: 1 });
  const timer = t.mock.method(Date, "now");
  try {
    const small = new Map([[path, runtime.currentTurnFileChanges.get(path)!]]);
    assert.equal(buildTurnFileChangeSummary(small)?.additions, 2);
    assert.equal(timer.mock.callCount(), 0);
  } finally {
    timer.mock.restore();
  }
});

test("oversize snapshots do not turn partial work into complete totals", async () => {
  for (const content of [
    "x".repeat(4096),
    "\n".repeat(2048),
    ("x".repeat(200) + "\n").repeat(500),
  ]) {
    const runtime = fixture();
    runtime.edit(path);
    runtime.edit(resolve("fixture", "big.ts"), content);
    assert.deepEqual(await prepareTurnWaitFiles(runtime, signal), { changedFiles: 2, outlines: 1 });
  }
  const runtime = fixture();
  for (let i = 0; i < 100; i++) runtime.edit(resolve("fixture", i + ".ts"));
  const work = await prepareTurnWaitFiles(runtime, signal);
  assert.equal(work.changedFiles, 100);
  assert.equal(work.additions, undefined);
  assert.equal(work.deletions, undefined);
  assert.ok((work.outlines ?? 0) < 100);
});

test("before the first slice or between files, cancellation and scope changes discard the report", async () => {
  for (const action of ["immediate", "cancel", "rewrite", "scope"] as const) {
    const runtime = fixture();
    runtime.edit(path);
    runtime.edit(resolve("fixture", "other.ts"));
    const controller = new AbortController();
    const lookup = test.mock.method(runtime.readFileState, "get");
    const pending = prepareTurnWaitFiles(runtime, controller.signal);
    assert.equal(lookup.mock.callCount(), 0);
    if (action !== "immediate") await yieldTask();
    if (action === "rewrite") runtime.edit(path, beforeContent);
    else if (action === "scope") runtime.currentTurnFileChanges = new Map();
    else controller.abort();
    const calls = lookup.mock.callCount();
    assert.deepEqual(await pending, {});
    assert.equal(lookup.mock.callCount(), calls);
    lookup.mock.restore();
  }
});
