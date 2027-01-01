import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSessionId,
  getCurrentModelInvocationContext,
  SessionEventType,
  type FileSystemPort,
  type ModelTextRequest,
  type ModelTextResult,
  type SessionEvent,
  type TodoItem,
} from "@lcode/contracts";
import { AgentRuntime } from "./agent-runtime.js";
import { checklistModel, checklistStore } from "./todo-interaction.test-support.js";

const pending: TodoItem[] = [
  { content: "Check sources", priority: "medium", status: "completed" },
  { content: "Check tests", priority: "medium", status: "completed" },
  { content: "Report findings", priority: "medium", status: "pending" },
];
const answer = "No matching files were found.";
const resume = "The checklist update is complete.";
const usage = { inputTokens: 10, outputTokens: 3, totalTokens: 13 };

for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(`${deliveryKind}: one blank stop after a 2/3 pending checklist resumes the same turn`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "lcode-todo-blank-"));
    const streaming = deliveryKind === "desktop-continuous";
    const events: SessionEvent[] = [];
    const requests: ModelTextRequest[] = [];
    const writes: TodoItem[][] = [];
    const persisted: unknown[] = [];
    const removed: string[] = [];
    const searches: string[] = [];
    let acceptsBlankStop: boolean | undefined;
    const model = checklistModel((request): ModelTextResult => {
      requests.push(request);
      const step = requests.length;
      if (step <= 3) {
        return {
          text: "",
          finishReason: "tool-calls",
          usage,
          toolCalls: Array.from({ length: step === 3 ? 1 : 3 }, (_, i) => ({
            id: `glob-${step}-${i}`,
            name: "Glob",
            input: { pattern: `fixture-${step}-${i}.*` },
          })),
        };
      }
      if (step === 4) {
        return {
          text: "",
          finishReason: "tool-calls",
          usage,
          toolCalls: [{ id: "pending", name: "TodoWrite", input: { todos: pending } }],
        };
      }
      if (step === 5) {
        acceptsBlankStop = getCurrentModelInvocationContext()?.allowBlankStopContinuation;
        return {
          text: "",
          blankStop: true,
          finishReason: "stop",
          usage: { inputTokens: 100, outputTokens: 4, totalTokens: 104 },
        };
      }
      return { text: answer, finishReason: "stop", usage };
    }, streaming);
    const runtime = new AgentRuntime(
      createSessionId(),
      {
        clientMode: deliveryKind,
        deliveryKind,
        workingDirectory: root,
        mode: "yolo",
        taskType: "interactive",
        modelSelection: { providerId: "fixture", modelId: "fixture" },
        compact: { enabled: false },
        memory: { enabled: false },
        mcp: { enabled: false },
        subagents: { enabled: false },
        titleGeneration: { enabled: false },
        modelStreaming: streaming ? "on" : "off",
        toolAllowlist: ["Glob", "TodoWrite"],
        nativeSearchEnhancementsEnabled: false,
      },
      {
        modelFactory: () => model,
        fileSystemPort: {
          searchFiles: async ({ pattern }: { pattern: string }) => {
            searches.push(pattern);
            return { files: [], truncated: false, durationMs: 1 };
          },
        } as unknown as FileSystemPort,
        sessionStore: {
          ...checklistStore(writes, [], persisted),
          removeMessage: async ({ messageID }) => {
            removed.push(messageID);
          },
        },
        eventStore: {
          append: async (event: SessionEvent) => {
            const stored = { ...event, sequenceNumber: events.length + 1 };
            events.push(stored);
            return stored;
          },
          getEvents: async () => events,
        } as never,
      },
    );
    t.after(async () => {
      try {
        await runtime.closeBrowserSession();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
    (runtime as unknown as { ensureContextInitialized(): Promise<void> }).ensureContextInitialized =
      async () => {};
    await runtime.executeTurn("Check the fixture files and summarize.", undefined, {
      abortSignal: t.signal,
    });
    assert.equal(requests.length, 6);
    assert.equal(acceptsBlankStop, true);
    assert.deepEqual(
      requests[3]!.tools?.map((tool) => tool.name),
      ["TodoWrite"],
    );
    assert.equal(JSON.stringify(requests[4]!.messages).split(resume).length - 1, 1);
    const continuation = "Do not repeat completed actions";
    assert.ok(!JSON.stringify(requests[4]!.messages).includes(continuation));
    assert.equal(JSON.stringify(requests[5]!.messages).split(continuation).length - 1, 1);
    for (const request of requests.slice(4)) {
      assert.ok(request.tools?.some((tool) => tool.name === "Glob"));
      assert.equal(
        request.messages.filter((m) => m.role === "tool" && m.toolCallId === "pending").length,
        1,
      );
    }
    assert.deepEqual(writes, [pending]);
    assert.equal(searches.length, 7);
    assert.equal(new Set(searches).size, 7);
    assert.ok(!JSON.stringify([persisted, events]).includes(resume));
    assert.ok(!JSON.stringify([persisted, events]).includes(continuation));
    const steps = events.filter((e) => e.type === SessionEventType.ModelComplete);
    assert.equal(steps.length, 6);
    assert.equal(steps[4]!.payload.usage.outputTokens, 4);
    assert.deepEqual(removed, [steps[4]!.payload.contextSample?.assistantMessageId]);
    assert.equal(events.filter((e) => e.type === SessionEventType.TurnStarted).length, 1);
    assert.ok(!events.some((e) => e.type === SessionEventType.TurnError));
    const completed = events.filter((e) => e.type === SessionEventType.TurnComplete);
    assert.deepEqual(
      completed.map((e) => e.payload.response),
      [answer],
    );
    assert.equal(completed[0]!.payload.usage?.modelRequestCount, 6);
    assert.equal(completed[0]!.payload.usage?.outputTokens, 5 * usage.outputTokens + 4);
  });
}
