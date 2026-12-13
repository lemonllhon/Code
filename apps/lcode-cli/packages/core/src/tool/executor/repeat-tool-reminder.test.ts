import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { createDenyPermissionBroker } from "../../permission/broker.js";
import { PermissionService } from "../../permission/service.js";
import { ToolRegistryImpl } from "../registry.js";
import type { ToolEntry } from "../types.js";
import { createToolExecutor } from "./impl.js";

function createTestTool(
  name: string,
  handler: ToolEntry["handler"],
  needsApproval = false,
): ToolEntry {
  const schema = {
    additionalProperties: true,
    properties: {},
    type: "object",
  };
  return {
    capability: name,
    handler,
    inputSchema: schema,
    metadata: {
      concurrentSafe: true,
      description: name,
      destructive: false,
      name,
      needsApproval,
      readOnly: true,
      riskLevel: "low",
      sideEffectScope: "none",
    },
    outputSchema: schema,
    permission: {
      alwaysAllowPatternSources: ["toolName"],
      denyPriority: "beforeAsk",
      needsApproval,
      patternSources: ["toolName"],
      permission: name,
      reason: name,
      riskLevel: "low",
      sideEffectScope: "none",
    },
    resultBudget: {
      maxInlineBytes: 32_768,
      maxModelBytes: 32_768,
      preview: { direction: "head", maxBytes: 2_000 },
      strategy: "truncate",
    },
    runtimeInputSchema: z.record(z.unknown()),
    runtimeOutputSchema: z.unknown(),
    timeout: { defaultMs: 5_000, maxMs: 5_000 },
    trace: { recordInput: "summary", recordOutput: "summary", required: false },
  };
}

function buildExecutor() {
  const registry = new ToolRegistryImpl();
  registry.register(
    createTestTool("Grep", async (input) => `hits for ${JSON.stringify(input)}`),
  );
  registry.register(createTestTool("TodoWrite", async () => ({ ok: true })));
  registry.register(createTestTool("TodoRead", async () => ({ todos: [] })));
  registry.register(createTestTool("AskUserQuestion", async () => ({ answer: "yes" })));
  registry.register(
    createTestTool("TaskOutput", async (input) => {
      const rec = input as { cursorStart?: number; nextCursor?: number; status?: string };
      return {
        retrieval_status: rec.status === "completed" ? "success" : "not_ready",
        task: {
          cursorStart: rec.cursorStart ?? 100,
          description: "build",
          nextCursor: rec.nextCursor ?? 100,
          output: "",
          status: rec.status ?? "running",
          task_id: "t1",
          task_type: "local_bash",
        },
      };
    }),
  );
  registry.register(
    createTestTool("RestrictedBash", async () => "ok", true),
  );

  return createToolExecutor({
    emitEvent: async () => {},
    permissionBroker: createDenyPermissionBroker(),
    permissionService: new PermissionService(),
    registry,
    sessionId: "sess_repeat_test" as never,
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
  });
}

test("ToolExecutor injects repeat-tool-reminder at thresholds [3, 5] across key-order permutations and transparent TodoWrite calls", async () => {
  const executor = buildExecutor();
  const longPayload = "X".repeat(650);

  const r1 = await executor.execute({
    id: "c1",
    input: { b: longPayload, a: "foo" },
    name: "Grep",
  });
  assert.ok(!String(r1.modelContent ?? "").includes("<system-reminder>"));

  // Transparent TodoWrite must neither increment nor reset the Grep streak
  await executor.execute({
    id: "todo_1",
    input: { todos: [{ status: "in_progress", title: "searching" }] },
    name: "TodoWrite",
  });

  const r2 = await executor.execute({
    id: "c2",
    input: { a: "foo", b: longPayload },
    name: "Grep",
  });
  assert.ok(!String(r2.modelContent ?? "").includes("<system-reminder>"));

  await executor.execute({ id: "todo_2", input: {}, name: "TodoRead" });

  // 3rd identical Grep (with interleaved TodoWrite/TodoRead) -> gentle reminder!
  const r3 = await executor.execute({
    id: "c3",
    input: { a: "foo", b: longPayload },
    name: "Grep",
  });
  assert.match(String(r3.modelContent ?? ""), /<system-reminder>[\s\S]*3 times consecutively/);

  // 4th -> no reminder
  const r4 = await executor.execute({
    id: "c4",
    input: { a: "foo", b: longPayload },
    name: "Grep",
  });
  assert.ok(!String(r4.modelContent ?? "").includes("<system-reminder>"));

  // 5th -> detailed reminder with capped argument preview!
  const r5 = await executor.execute({
    id: "c5",
    input: { a: "foo", b: longPayload },
    name: "Grep",
  });
  const text5 = String(r5.modelContent ?? "");
  assert.match(text5, /consecutive_calls: 5/);
  assert.match(text5, /more chars\)/);
});

test("ToolExecutor counts denied calls, resets on user turn / progressing TaskOutput, and catches stagnant TaskOutput polling", async () => {
  const executor = buildExecutor();

  // Denied calls (PermissionDenied) count toward repeat threshold!
  await executor.execute({ id: "d1", input: { cmd: "rm -rf /" }, name: "RestrictedBash" });
  await executor.execute({ id: "d2", input: { cmd: "rm -rf /" }, name: "RestrictedBash" });
  const d3 = await executor.execute({
    id: "d3",
    input: { cmd: "rm -rf /" },
    name: "RestrictedBash",
  });
  assert.equal(d3.success, false);
  assert.match(String(d3.modelContent ?? ""), /<system-reminder>/);

  // User turn reset clears the streak
  executor.resetRepeatCallTracker?.();
  const dAfterReset = await executor.execute({
    id: "d4",
    input: { cmd: "rm -rf /" },
    name: "RestrictedBash",
  });
  assert.ok(!String(dAfterReset.modelContent ?? "").includes("<system-reminder>"));

  // Progressing TaskOutput (nextCursor > cursorStart) resets chain and never fires reminder
  for (let i = 1; i <= 4; i++) {
    const prog = await executor.execute({
      id: `p_${i}`,
      input: { cursorStart: 0, nextCursor: 500, status: "running" },
      name: "TaskOutput",
    });
    assert.ok(!String(prog.modelContent ?? "").includes("<system-reminder>"));
  }

  // Stagnant TaskOutput (cursorStart === nextCursor while running) DOES trigger reminder on 3rd empty poll
  await executor.execute({
    id: "s1",
    input: { cursorStart: 500, nextCursor: 500, status: "running" },
    name: "TaskOutput",
  });
  await executor.execute({
    id: "s2",
    input: { cursorStart: 500, nextCursor: 500, status: "running" },
    name: "TaskOutput",
  });
  const s3 = await executor.execute({
    id: "s3",
    input: { cursorStart: 500, nextCursor: 500, status: "running" },
    name: "TaskOutput",
  });
  assert.match(String(s3.modelContent ?? ""), /<system-reminder>/);
});
