import assert from "node:assert/strict";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { InMemoryRuntimeTaskRegistry } from "../../runtime-task/registry.js";
import type { ToolExecutionContext } from "../types.js";
import { taskOutputToolEntry } from "./task-output.js";

function createTestContext(
  overrides: Partial<ToolExecutionContext> & { registry: InMemoryRuntimeTaskRegistry },
): ToolExecutionContext {
  const { registry, ...rest } = overrides;
  return {
    abortSignal: new AbortController().signal,
    readFileState: new Map(),
    runtimeScope: "main",
    runtimeTaskRegistry: registry,
    sessionId: "sess_cursor_test" as never,
    toolCallId: "call_cursor_1",
    traceId: "trace_cursor_1" as never,
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    ...rest,
  };
}

test("TaskOutput streams incremental chunks past 30KB for running bash without freezing on head", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-task-cursor-"));
  t.after(async () => {
    await rm(dir, { force: true, recursive: true });
  });
  const logPath = join(dir, "build.log");
  const chunkA = "A".repeat(20_000) + "\nSTAGE_1_DONE\n";
  const chunkB = "B".repeat(20_000) + "\nSTAGE_2_DONE\n";
  const chunkC = "C".repeat(20_000) + "\nSTAGE_3_DONE\n";
  await writeFile(logPath, chunkA + chunkB, "utf8");

  const registry = new InMemoryRuntimeTaskRegistry();
  registry.register({
    description: "long cargo build",
    isBackgrounded: true,
    outputFile: logPath,
    startTime: Date.now(),
    status: "running",
    taskId: "bash_inc_1",
    type: "local_bash",
  });

  const ctx = createTestContext({
    executionPort: {
      getBackgroundTask: async () => ({
        command: "cargo build",
        outputPath: logPath,
        startedAt: Date.now(),
        status: "running",
        workId: "bash_inc_1",
      }),
    } as never,
    registry,
  });

  // Poll 1: reads first ~32KB window (contains STAGE_1_DONE, hasMore=true)
  const first = (await taskOutputToolEntry.handler(
    { block: false, task_id: "bash_inc_1", timeout: 1_000 },
    ctx,
  )) as {
    retrieval_status: string;
    task: {
      cursorStart?: number;
      hasMore?: boolean;
      nextCursor?: number;
      output: string;
      totalBytes?: number;
    };
  };
  assert.equal(first.retrieval_status, "not_ready");
  assert.equal(first.task.cursorStart, 0);
  assert.equal(first.task.hasMore, true);
  assert.ok(first.task.output.includes("STAGE_1_DONE"));
  assert.ok(!first.task.output.includes("STAGE_2_DONE"));

  // Poll 2: advances from first.task.nextCursor and sees STAGE_2_DONE!
  const second = (await taskOutputToolEntry.handler(
    { block: false, task_id: "bash_inc_1", timeout: 1_000 },
    ctx,
  )) as typeof first;
  assert.equal(second.task.cursorStart, first.task.nextCursor);
  assert.ok(second.task.output.includes("STAGE_2_DONE"));
  assert.ok(!second.task.output.includes("STAGE_1_DONE"));
  assert.equal(second.task.hasMore, false);

  // Poll 3 with no new output: zero duplicate re-transmission
  const idle = (await taskOutputToolEntry.handler(
    { block: false, task_id: "bash_inc_1", timeout: 1_000 },
    ctx,
  )) as typeof first;
  assert.equal(idle.task.output, "");
  assert.equal(idle.task.cursorStart, second.task.nextCursor);
  assert.equal(idle.task.nextCursor, second.task.nextCursor);
  const idleModelText = String(taskOutputToolEntry.formatModelContent!(idle));
  assert.match(idleModelText, /no new output since byte/);

  // Process appends chunkC while still running -> Poll 4 sees STAGE_3_DONE!
  await appendFile(logPath, chunkC, "utf8");
  const fourth = (await taskOutputToolEntry.handler(
    { block: false, task_id: "bash_inc_1", timeout: 1_000 },
    ctx,
  )) as typeof first;
  assert.ok(fourth.task.output.includes("STAGE_3_DONE"));
  assert.ok(!fourth.task.output.includes("STAGE_2_DONE"));

  // Explicit cursor: 0 rewinds to head cleanly
  const rewound = (await taskOutputToolEntry.handler(
    { block: false, cursor: 0, task_id: "bash_inc_1", timeout: 1_000 } as never,
    ctx,
  )) as typeof first;
  assert.equal(rewound.task.cursorStart, 0);
  assert.ok(rewound.task.output.includes("STAGE_1_DONE"));
});

test("TaskOutput preserves multi-byte UTF-8 characters split across incremental chunk boundaries", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-task-utf8-"));
  t.after(async () => {
    await rm(dir, { force: true, recursive: true });
  });
  const logPath = join(dir, "utf8.log");
  // Incremental window is 32_000 bytes: place a 3-byte Chinese sequence ("中文验收🚀") spanning byte 31_999..32_015
  const prefix = "x".repeat(31_999);
  const suffix = "中文验收🚀完毕\n";
  await writeFile(logPath, prefix + suffix, "utf8");

  const registry = new InMemoryRuntimeTaskRegistry();
  registry.register({
    description: "utf8 build",
    isBackgrounded: true,
    outputFile: logPath,
    startTime: Date.now(),
    status: "running",
    taskId: "bash_utf8_1",
    type: "local_bash",
  });

  const ctx = createTestContext({
    executionPort: {
      getBackgroundTask: async () => ({
        command: "build",
        outputPath: logPath,
        startedAt: Date.now(),
        status: "running",
        workId: "bash_utf8_1",
      }),
    } as never,
    registry,
  });

  const part1 = (await taskOutputToolEntry.handler(
    { block: false, task_id: "bash_utf8_1", timeout: 1_000 },
    ctx,
  )) as { task: { nextCursor?: number; output: string } };
  const part2 = (await taskOutputToolEntry.handler(
    { block: false, task_id: "bash_utf8_1", timeout: 1_000 },
    ctx,
  )) as { task: { nextCursor?: number; output: string } };

  assert.ok(!part1.task.output.includes("\uFFFD"), "part1 must not contain U+FFFD");
  assert.ok(!part2.task.output.includes("\uFFFD"), "part2 must not contain U+FFFD");
  assert.equal(part1.task.nextCursor, 31_999);
  assert.equal(part1.task.output + part2.task.output, prefix + suffix);
});

test("TaskOutput skips huge lag with lossyGapBytes and yields early on user steer during block=true", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-task-steer-"));
  t.after(async () => {
    await rm(dir, { force: true, recursive: true });
  });
  const logPath = join(dir, "noisy.log");
  const hugeContent = "Z".repeat(600_000) + "\nRECENT_TAIL_MARKER\n";
  await writeFile(logPath, hugeContent, "utf8");

  const registry = new InMemoryRuntimeTaskRegistry();
  registry.register({
    description: "noisy watch",
    isBackgrounded: true,
    outputFile: logPath,
    startTime: Date.now(),
    status: "running",
    taskId: "bash_steer_1",
    type: "local_bash",
  });

  let steered = false;
  setTimeout(() => {
    steered = true;
  }, 60);

  const startedAt = Date.now();
  const res = (await taskOutputToolEntry.handler(
    { block: true, task_id: "bash_steer_1", timeout: 10_000 },
    createTestContext({
      executionPort: {
        getBackgroundTask: async () => ({
          command: "watch",
          outputPath: logPath,
          startedAt: Date.now(),
          status: "running",
          workId: "bash_steer_1",
        }),
      } as never,
      hasPendingSteer: () => steered,
      registry,
    }),
  )) as {
    retrieval_status: string;
    task: {
      interruptedBySteer?: boolean;
      lossyGapBytes?: number;
      output: string;
    };
  };

  const elapsedMs = Date.now() - startedAt;
  assert.ok(elapsedMs < 2_000, `expected early steer wakeup, got ${elapsedMs}ms`);
  assert.equal(res.retrieval_status, "not_ready");
  assert.equal(res.task.interruptedBySteer, true);
  assert.ok((res.task.lossyGapBytes ?? 0) > 500_000);
  assert.ok(res.task.output.includes("RECENT_TAIL_MARKER"));
  const modelText = String(taskOutputToolEntry.formatModelContent!(res));
  assert.match(modelText, /<interrupted_by_steer>true<\/interrupted_by_steer>/);
});
