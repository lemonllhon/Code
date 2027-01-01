import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSessionId,
  SessionEventType,
  type FileSystemPort,
  type ModelTextRequest,
  type ModelTextResult,
  type SessionEvent,
  type TodoItem,
} from "@lcode/contracts";
import { AgentRuntime } from "./agent-runtime.js";
import { checklistDraft, checklistModel, checklistStore } from "./todo-interaction.test-support.js";

const todos: TodoItem[] = [
  { content: "Verify the fixtures", status: "in_progress", priority: "medium" },
];
const work = ["Glob", "Edit", "Write", "Bash", "BashBatch", "Git"];
const answer = "Verified.";

for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(`${deliveryKind}: three checklist checkpoints keep the working catalog and resume once`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "lcode-stable-catalog-"));
    const streaming = deliveryKind === "desktop-continuous";
    // 覆盖先工作后建单、先主动建单后复核两条路径。第二次复核额外模拟误发调用。
    const checkpoints = streaming ? [6, 13, 20] : [8, 15, 22];
    const last = checkpoints[2]!;
    const requests: ModelTextRequest[] = [];
    const events: SessionEvent[] = [];
    const persisted: unknown[] = [];
    const writes: TodoItem[][] = [];
    const searches: string[] = [];
    const commands: string[] = [];
    const model = checklistModel((request): ModelTextResult => {
      requests.push(request);
      const step = requests.length;
      const call = (name: string, input: Record<string, unknown>) => ({
        id: `${name}-${step}`,
        name,
        input,
      });
      const todo = call("TodoWrite", { todos });
      const result = { text: "", usage: {}, finishReason: "tool-calls" };
      if (!streaming && step === 1) return { ...result, toolCalls: [todo] };
      if (checkpoints.includes(step)) {
        const mixed = step === checkpoints[1] && streaming;
        return {
          ...result,
          text: mixed ? checklistDraft : "",
          toolCalls: mixed
            ? [
                call("Glob", { pattern: "forbidden.*" }),
                todo,
                call("Bash", { command: "echo forbidden" }),
              ]
            : [todo],
        };
      }
      if (step < last)
        return { ...result, toolCalls: [call("Glob", { pattern: `item-${step}.*` })] };
      if (step === last + 1)
        return { ...result, toolCalls: [call("Bash", { command: "echo verified" })] };
      return { text: answer, usage: {}, finishReason: "stop" };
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
        nativeSearchEnhancementsEnabled: false,
        modelStreaming: streaming ? "on" : "off",
        toolAllowlist: [...work, "TodoWrite", "ToolSearch"],
        capabilityExposure: "grouped",
      },
      {
        modelFactory: () => ({
          ...model,
          properties: { ...model.properties, requiresStableToolCatalog: true },
        }),
        fileSystemPort: {
          searchFiles: async ({ pattern }: { pattern: string }) => {
            searches.push(pattern);
            return { files: [], truncated: false, durationMs: 1 };
          },
        } as unknown as FileSystemPort,
        executionPort: {
          async run({ command }) {
            assert.equal(command.mode, "shell");
            commands.push(command.command);
            const empty = { text: "", bytes: 0, truncated: false };
            return {
              status: "completed",
              exitCode: 0,
              stdout: empty,
              stderr: empty,
              durationMs: 1,
              timedOut: false,
              cancelled: false,
              startedAt: new Date(),
              completedAt: new Date(),
            };
          },
        },
        sessionStore: checklistStore(writes, [], persisted),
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
    await runtime.executeTurn("Fix the flaky fixture test", undefined, { abortSignal: t.signal });
    assert.equal(requests.length, last + 2);
    const catalog = requests[0]!.tools!;
    for (const name of work)
      assert.ok(
        catalog.some((tool) => tool.name === name),
        name,
      );
    for (const [index, request] of requests.entries()) {
      assert.deepEqual(request.tools, catalog, `request ${index + 1}`);
      const body = JSON.stringify(request.messages);
      assert.equal(body.split("Optional checks within").length, 2, `task guidance at ${index + 1}`);
      assert.doesNotMatch(body, /temporarily limited to TodoWrite|infer missing tools/);
      assert.equal(
        body.split("Call TodoWrite once").length - 1,
        checkpoints.filter((step) => step <= index + 1).length,
      );
    }
    const restored = JSON.stringify(requests[last]!.messages);
    const reminder = restored.slice(restored.lastIndexOf("The checklist update is complete."));
    for (const name of work) assert.ok(reminder.includes(name), name);
    assert.equal(writes.length, streaming ? 3 : 4);
    assert.equal(searches.length, streaming ? 17 : 18);
    assert.equal(new Set(searches).size, searches.length);
    assert.deepEqual(commands, ["echo verified"]);
    assert.deepEqual(
      events
        .filter((e) => e.type === SessionEventType.ToolCallError)
        .map((e) => e.payload.error.type),
      streaming ? ["todo_review_required", "todo_review_required"] : [],
    );
    assert.deepEqual(
      events.filter((e) => e.type === SessionEventType.TurnComplete).map((e) => e.payload.response),
      [answer],
    );
    assert.ok(!JSON.stringify([persisted, events, requests]).includes(checklistDraft));
    assert.ok(!JSON.stringify([persisted, events]).includes("Call TodoWrite once"));
  });
}
