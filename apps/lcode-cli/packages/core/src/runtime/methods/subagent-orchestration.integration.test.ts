import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSessionId,
  createRootTraceContext,
  createInMemorySessionEventStore,
  getCurrentModelInvocationContext,
  type Model,
  type ModelSelection,
  type ModelTextRequest,
  type ModelTextResult,
} from "@lcode/contracts";
import { AgentRuntime } from "../agent-runtime.js";
import type { AgentRuntimeInternal } from "../internal.js";

const main = { providerId: "host", modelId: "planner" };
const assigned = {
  providerId: "agent",
  modelId: "worker",
  options: { reasoningLevel: "high", speed: "fast" },
};
const replacement = { providerId: "other", modelId: "alternative" };

function fixtureModel(
  model: ModelSelection,
  next: (request: ModelTextRequest) => Promise<ModelTextResult>,
): Model {
  return {
    options: {},
    ...model,
    optionSpecs: { maxOutputTokens: { max: 4096 }, reasoningLevel: { values: ["high"] } },
    properties: {
      contextWindow: 128000,
      inputFormat: { supportsText: true },
      outputFormat: { supportsText: true },
      supportsToolCall: true,
      supportsMidConversationSystem: true,
    },
    generateText: next,
  } as unknown as Model;
}

for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(
    `${deliveryKind} assignment keeps its own model, observes a targeted switch and reports the activated model`,
    { timeout: 20000 },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), "lcode-assigned-"));
      const sessionId = createSessionId();
      const trace = createRootTraceContext({ sessionId });
      const start = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const calls: ModelSelection[] = [];
      const budgets: unknown[] = [];
      const parent = new AgentRuntime(
        sessionId,
        {
          mode: "yolo",
          workingDirectory: root,
          workspacePath: root,
          modelSelection: main,
          deliveryKind,
          clientMode: deliveryKind,
          titleGeneration: { enabled: false },
          compact: { enabled: false },
          memory: { enabled: false },
          mcp: { enabled: false },
          subagents: { enabled: true, outputRootDir: root },
          modelStreaming: "off",
        },
        {
          eventStore: createInMemorySessionEventStore(),
          modelFactory: ({ selection }) =>
            fixtureModel(selection, async () => {
              calls.push(selection);
              budgets.push(getCurrentModelInvocationContext()?.modelRetryBudget);
              if (calls.length === 1) {
                start.resolve();
                await release.promise;
                return {
                  text: "",
                  usage: {},
                  finishReason: "tool-calls",
                  toolCalls: [
                    { id: "read", name: "Read", input: { file_path: join(root, "fixture.txt") } },
                  ],
                };
              }
              return { text: "done", finishReason: "stop", usage: {} };
            }),
        },
      );
      t.after(async () => {
        release.resolve();
        await parent.closeBrowserSession();
        await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      });
      const runtime = parent as unknown as AgentRuntimeInternal;
      const launch = runtime.subagentPort!.launch(
        {
          sessionId,
          agentType: "general-purpose",
          description: "Implement",
          prompt: "Do this",
          parentToolCallId: "dispatch",
          trace,
          workingDirectory: root,
          workspaceRoot: root,
          orchestration: { id: "api", selection: assigned, retries: 2 },
        },
        { signal: t.signal },
      );
      await Promise.race([
        start.promise,
        launch.then(() => assert.fail("No assigned request started")),
      ]);
      const task = Object.values(runtime.runtimeTaskRegistry.all())[0]!;
      assert.equal(
        await parent.setExecutionFailoverTarget({
          modelSelection: main,
          sourceCommandId: "main-change",
          observedTargets: { backgroundWorkIds: [task.agentId] },
          traceContext: trace,
        }),
        "stale",
      );
      const receipt = await parent.controlOrchestratedSubagent({
        agentId: task.agentId,
        childSessionId: task.childSessionId!,
        expectedAttempt: task.lifecycleId!,
        commandId: "switch",
        action: "switch",
        selection: replacement,
      });
      assert.equal(receipt.status, "switchPending");
      release.resolve();
      assert.equal((await launch).status, "completed");
      assert.deepEqual(calls, [assigned, replacement]);
      assert.deepEqual(budgets, [{ maxAttempts: 3 }, { maxAttempts: 3 }]);
      assert.deepEqual(parent.getSessionModelSelection(), main);
      assert.deepEqual(runtime.runtimeTaskRegistry.get(task.agentId)?.modelSelection, replacement);
    },
  );
}
