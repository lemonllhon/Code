import { admitPrompt } from "./methods/prompt-admission.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSessionId,
  createInMemorySessionEventStore,
  type Model,
  type ModelTextRequest,
  type ModelTextResult,
  type TurnInputIntentMetadata,
} from "@lcode/contracts";
import { AgentRuntime } from "./agent-runtime.js";

const intent: TurnInputIntentMetadata = {
  sourceCommandId: "orchestrate",
  queueItemId: "q",
  clientId: "ui",
  kind: "sendText",
  admissionSeq: 1,
  admittedAt: 1,
  requestedDelivery: "startNow",
  admittedDelivery: "startNow",
  orchestration: {
    mode: "steps",
    stages: [
      [{ id: "spec", kind: "main", task: "author acceptance criteria" }],
      ["api", "view"].map((id) => ({
        id,
        kind: "agent" as const,
        task: "build " + id,
        selection: { providerId: "workers", modelId: id },
      })),
      [{ id: "accept", kind: "main", task: "check both deliverables" }],
    ],
  },
};
for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const) {
  for (const modelStreaming of ["on", "off"] as const) {
    test(
      deliveryKind +
        " " +
        modelStreaming +
        " real turn binds two child models between main stages and clears routing afterwards",
      { timeout: 30000 },
      async (t) => {
        const root = await mkdtemp(join(tmpdir(), "lcode-orchestrate-"));
        const requests: string[] = [];
        const children: string[] = [];
        const bothDispatched = Promise.withResolvers<void>();
        const plannedTools: string[][] = [];
        const modelSelection = { providerId: "session", modelId: "lead" };
        const runtime = new AgentRuntime(
          createSessionId(),
          {
            workingDirectory: root,
            workspacePath: root,
            modelSelection,
            deliveryKind,
            clientMode: deliveryKind,
            mode: "yolo",
            titleGeneration: { enabled: false },
            compact: { enabled: false },
            memory: { enabled: false },
            mcp: { enabled: false },
            subagents: { enabled: true, outputRootDir: root },
            modelStreaming,
          },
          {
            eventStore: createInMemorySessionEventStore(),
            modelFactory: ({ selection }) => {
              async function next(request: ModelTextRequest): Promise<ModelTextResult> {
                if (selection.providerId === "workers") {
                  children.push(selection.modelId);
                  if (children.length === 2) bothDispatched.resolve();
                  await bothDispatched.promise;
                  return {
                    text: selection.modelId + " deliverable",
                    finishReason: "stop",
                    usage: {},
                  };
                }
                requests.push(JSON.stringify(request.messages));
                plannedTools.push(request.tools?.map((t) => t.name) ?? []);
                if (requests.length === 2)
                  return {
                    text: "",
                    usage: {},
                    finishReason: "tool-calls",
                    toolCalls: ["api", "view"].map((id) => ({
                      id: "launch-" + id,
                      name: "Agent",
                      input: {
                        orchestrationTaskId: id,
                        subagent_type: "general-purpose",
                        description: "implement " + id,
                        prompt: "use criteria for " + id,
                      },
                    })),
                  };
                return {
                  text:
                    requests.length === 1
                      ? "approved spec"
                      : requests.length === 5
                        ? "```lcode-orchestration\n" +
                          JSON.stringify(intent.orchestration) +
                          "\n```"
                        : "verified",
                  finishReason: "stop",
                  usage: {},
                };
              }
              return {
                ...selection,
                options: {},
                optionSpecs: { maxOutputTokens: { max: 4096 }, reasoningLevel: { values: [] } },
                properties: {
                  contextWindow: 128000,
                  inputFormat: { supportsText: true },
                  outputFormat: { supportsText: true },
                  supportsToolCall: true,
                  supportsMidConversationSystem: true,
                },
                generateText: async (request: ModelTextRequest) => next(request),
                streamText: async function* (request: ModelTextRequest) {
                  const r = await next(request);
                  for (const toolCall of r.toolCalls ?? []) yield { type: "tool_call", toolCall };
                  if (r.text) yield { type: "text_delta", text: r.text };
                  yield { type: "finish", finishReason: r.finishReason, usage: r.usage };
                },
              } as unknown as Model;
            },
          },
        );
        t.after(async () => {
          await runtime.closeBrowserSession();
          await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
        });
        await runtime.executeTurn("build", undefined, { intent, abortSignal: t.signal });
        assert.ok(requests[0]?.includes("author acceptance criteria"), requests[0]?.slice(-500));
        assert.ok(requests[1]?.includes("build view"), requests[1]?.slice(-500));
        assert.deepEqual(children.sort(), ["api", "view"], requests.at(-1)?.slice(-1100));
        assert.equal(requests.length, 3);
        assert.ok(requests[2]?.includes("check both deliverables"));
        assert.ok(requests[2]?.includes("view deliverable"));
        assert.ok(requests[2]?.includes("api deliverable"));
        await runtime.executeTurn("ordinary", undefined, { abortSignal: t.signal });
        assert.ok(!requests[3]?.includes("Task orchestration for this user turn only"));
        await runtime.executeTurn("draft", undefined, {
          intent: {
            ...intent,
            sourceCommandId: "draft",
            orchestration: { mode: "auto", stages: [] },
          },
          abortSignal: t.signal,
        });
        assert.deepEqual(plannedTools[4], []);
        assert.equal(requests.length, 5);
        assert.deepEqual(runtime.getSessionModelSelection(), modelSelection);
      },
    );
  }
}

test("busy guide input containing a plan is queued with its original selection", async () => {
  const queued: { delivery: string; intent: TurnInputIntentMetadata }[] = [];
  const runtime = {
    hasActiveOrQueuedTurnWork: () => true,
    activeTurn: { steerable: true },
    steerTurn: () => assert.fail("a plan cannot be merged into another turn"),
    enqueueDeferredInput: async (input: (typeof queued)[number]) => {
      queued.push(input);
      return { kind: "queued" };
    },
  } as unknown as ThisParameterType<typeof admitPrompt>;
  const result = await admitPrompt.call(runtime, "queued", undefined, {
    queueDelivery: "guide",
    intent: { ...intent, requestedDelivery: "guide" },
  });
  assert.equal(result.kind, "queued");
  assert.equal(queued[0]?.delivery, "queue");
  assert.equal(queued[0]?.intent.admittedDelivery, "queue");
  assert.equal(queued[0]?.intent.fallbackReasonCode, "guide.orchestrationRequiresQueue");
  assert.deepEqual(queued[0]?.intent.orchestration, intent.orchestration);
});
