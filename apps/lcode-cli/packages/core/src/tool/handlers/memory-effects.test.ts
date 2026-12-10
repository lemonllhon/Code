import assert from "node:assert/strict";
import test from "node:test";
import type { PermissionBrokerPort, ProjectMemoryEffectPort } from "@lcode/contracts";
import { memoryEffectWorkspaceKey } from "../../memory/effect-observation.js";
import { reviewHarness } from "../../memory/testing/review-test-fixtures.js";
import { PermissionService } from "../../permission/service.js";
import { createToolExecutor } from "../executor/impl.js";
import { ToolRegistryImpl } from "../registry.js";
import { memoryHistoryToolEntry } from "./memory-history.js";

const input = {
  action: "feedback",
  effectSessionId: "fixture-session",
  effectTurnId: "fixture-turn",
  fileName: "fact.md",
  expectedHash: `sha256:${"a".repeat(64)}`,
  feedback: "correction",
};

test("explicit feedback is unavailable to automation and subagents; effects diagnostics are read-only", async () => {
  const h = reviewHarness();
  const feedback = memoryHistoryToolEntry.resolvePermissionCapability!(input, h.context);
  assert.equal(feedback?.permission.alwaysAsk, true);
  assert.equal(feedback?.permission.approvalSource, "user");
  assert.equal(feedback?.permission.askOptions?.allowAlways, false);
  assert.equal(
    memoryHistoryToolEntry.resolvePermissionCapability!({ action: "effects" }, h.context)?.readOnly,
    true,
  );
  h.context.fileSystemPort!.projectMemory = {
    effects: {
      recordFeedback: async () => {
        throw new Error("must not reach feedback writer");
      },
    },
  } as never;
  for (const patch of [{ automationTurn: true }, { runtimeScope: "subagent" as const }]) {
    await assert.rejects(
      memoryHistoryToolEntry.handler(input, { ...h.context, ...patch }),
      /unavailable/u,
    );
  }
});

test("the executor requires a fresh user decision for each explicit feedback call even in full access", async () => {
  const { context } = reviewHarness();
  const writes: string[] = [];
  const recordFeedback: ProjectMemoryEffectPort["recordFeedback"] = async ({ feedback }) => {
    writes.push(feedback.commandId);
    return "recorded";
  };
  context.fileSystemPort!.projectMemory = { effects: { recordFeedback } } as never;
  const registry = new ToolRegistryImpl();
  registry.register(memoryHistoryToolEntry);
  // 普通主会话由执行器逐次审批，直接调用 handler 会跳过这个边界。
  const makeExecutor = (permissionBroker?: PermissionBrokerPort) =>
    createToolExecutor({
      registry,
      permissionService: new PermissionService(),
      permissionBroker,
      sessionId: context.sessionId,
      workingDirectory: context.workingDirectory,
      workspaceRoot: context.workspaceRoot,
      getMemoryRoot: () => context.memoryRoot,
      fileSystemPort: context.fileSystemPort,
      mode: "yolo",
      emitEvent: async () => {},
    });
  const call = (id: string) => ({ id, name: "MemoryHistory", input });
  const noClient = await makeExecutor().execute(call("no-client"));
  assert.equal(noClient.success, false);
  assert.match(noClient.error?.message ?? "", /No permission client configured/u);
  assert.deepEqual(writes, []);

  const requests: string[] = [];
  const executor = makeExecutor({
    async requestPermission(request) {
      requests.push(request.toolCallId);
      assert.equal(request.optionsPolicy, "no-always-allow");
      return { decision: request.toolCallId === "approved" ? "allow" : "deny" };
    },
  });
  const approved = await executor.execute(call("approved"));
  assert.deepEqual(approved.output, { status: "feedback", result: "recorded" });
  const denied = await executor.execute(call("denied"));
  assert.equal(denied.success, false);
  assert.deepEqual(requests, ["approved", "denied"]);
  assert.deepEqual(writes, ["approved"]);
});

test("effect diagnostics use the registered memory identity rather than a distinct execution binding", async () => {
  const h = reviewHarness();
  h.context.workspaceIdentity = "execution-binding";
  h.context.memoryWorkspaceIdentity = "memory-owner";
  let readScope;
  h.context.fileSystemPort!.projectMemory = {
    effects: {
      read: async (input: { workspaceKey: string }) => {
        readScope = input.workspaceKey;
        return {};
      },
    },
  } as never;
  await memoryHistoryToolEntry.handler({ action: "effects" }, h.context);
  assert.equal(readScope, memoryEffectWorkspaceKey("memory-owner", h.context.workspaceRoot));
});
