import assert from "node:assert/strict";
import test from "node:test";
import {
  SessionEventType,
  type ModelRequest,
  type PermissionBrokerRequest,
  type PermissionBrokerResult,
} from "@lcode/contracts";
import type { ToolEntry } from "../../tool/types.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { executeTurnCommand } from "./turn.js";

const wallet = () =>
  Object.assign(new Error("wallet_request_not_supported"), {
    code: "invalid_model_request",
    context: {
      source: "provider",
      providerCode: "wallet_request_not_supported",
      statusCode: 400,
      reason: "invalid_request",
      retryable: false,
    },
  });
const image = {
  type: "image" as const,
  mediaType: "image/png",
  dataUrl: "data:image/png;base64,eA==",
};
const description = "The screenshot has a red confirmation button.";

for (const stream of [false, true])
  for (const outcome of ["answer", "deny", "empty", "reject-again", "stale", "abort"] as const)
    test(`${stream ? "stream" : "generate"} wallet media recovery ${outcome}`, async () => {
      let questions = 0,
        reads = 0,
        requests = 0;
      const controller = new AbortController();
      const { runtime, model, storedEvents } = createMockRuntime(
        {
          language: "en-US",
          modelStreaming: stream ? "on" : "off",
          streamingToolExecution: "off",
          toolAllowlist: ["FixtureRead"],
        },
        undefined,
        undefined,
        {
          permissionBroker: {
            requestPermission: async (
              request: PermissionBrokerRequest,
            ): Promise<PermissionBrokerResult> => {
              questions++;
              assert.equal(request.toolName, "AskUserQuestion");
              assert.equal(request.sessionId, runtime.sessionId);
              if (outcome === "deny") return { decision: "deny" };
              if (outcome === "stale") runtime.branchGeneration++;
              if (outcome === "abort") controller.abort();
              const input = request.input as { questions: Array<{ question: string }> };
              return {
                decision: "modify",
                modifiedInput: {
                  ...input,
                  answers:
                    outcome === "empty" ? {} : { [input.questions[0]!.question]: description },
                },
              };
            },
          },
        },
      );
      runtime.registry.register({
        metadata: {
          name: "FixtureRead",
          readOnly: true,
          concurrentSafe: true,
          destructive: false,
          needsApproval: false,
          riskLevel: "low",
          sideEffectScope: "none",
        },
        inputSchema: { type: "object" },
        outputSchema: { type: "object" },
        handler: async () => {
          reads++;
          return {};
        },
        formatModelContent: () => [image],
      } as ToolEntry);
      if (outcome === "answer")
        runtime.messageHistory.addEntries([
          {
            message: { role: "system", content: "fixture current project scope" },
            metadata: { source: "project_scope" },
          } as never,
        ]);
      const actual: ModelRequest[] = [];
      function next(request: ModelRequest) {
        actual.push(request);
        requests++;
        assert.ok(requests <= 3, "no repeated question or tool replay");
        if (requests === 1)
          return {
            text: "",
            finishReason: "tool-calls",
            usage: {},
            toolCalls: [{ id: "read-fixture", name: "FixtureRead", input: {} }],
          };
        if (requests === 2) {
          assert.match(JSON.stringify(request.messages), /data:image/);
          throw wallet();
        }
        assert.doesNotMatch(JSON.stringify(request.messages), /data:image/);
        assert.match(JSON.stringify(request.messages), /red confirmation button/);
        if (outcome === "reject-again") throw wallet();
        return { text: "continued from description", finishReason: "stop", usage: {} };
      }
      model.generateText = async (request) => next(request);
      model.streamText = async function* (request) {
        const result = next(request);
        for (const toolCall of result.toolCalls ?? []) yield { type: "tool_call", toolCall };
        if (result.text) yield { type: "text_delta", text: result.text };
        yield { type: "finish", finishReason: result.finishReason, usage: {} };
      };
      const run = () =>
        executeTurnCommand.call(runtime, "Inspect screenshot and continue", undefined, {
          abortSignal: controller.signal,
        });
      if (outcome === "answer") assert.equal((await run()).response, "continued from description");
      else await assert.rejects(run);
      assert.equal(questions, 1);
      assert.equal(reads, 1);
      assert.equal(requests, outcome === "answer" || outcome === "reject-again" ? 3 : 2);
      assert.equal(
        model.properties.inputFormat.supportsImage,
        true,
        "global model capabilities remain unchanged",
      );
      const history = JSON.stringify(runtime.messageHistory.borrowReadOnlyRuntimeEntries());
      assert.match(history, /data:image/);
      const asks = storedEvents.filter((e) => e.type === SessionEventType.PermissionRequested);
      assert.equal(asks.length, 1);
      if (outcome === "answer") {
        assert.match(history, /red confirmation button/);
      }
    });

test("wallet rejection of actual text input does not offer media recovery", async () => {
  let asked = 0;
  const { runtime, model } = createMockRuntime({ modelStreaming: "off" }, undefined, undefined, {
    permissionBroker: {
      requestPermission: async () => {
        asked++;
        return { decision: "deny" };
      },
    },
  });
  model.generateText = async () => {
    throw wallet();
  };
  await assert.rejects(() => executeTurnCommand.call(runtime, "text only", undefined));
  assert.equal(asked, 0);
});

test("direct user media recovery expires at the next turn and never mutates original media", async () => {
  let questions = 0,
    mediaRequests = 0,
    requests = 0;
  const { runtime, model } = createMockRuntime(
    { language: "en-US", modelStreaming: "off" },
    undefined,
    undefined,
    {
      permissionBroker: {
        requestPermission: async (request) => {
          questions++;
          const input = request.input as { questions: Array<{ question: string }> };
          return {
            decision: "modify",
            modifiedInput: { ...input, answers: { [input.questions[0]!.question]: description } },
          };
        },
      },
    },
  );
  runtime.messageHistory.addUser([image]);
  model.generateText = async (request) => {
    requests++;
    if (JSON.stringify(request.messages).includes("data:image")) {
      mediaRequests++;
      throw wallet();
    }
    assert.match(JSON.stringify(request.messages), /red confirmation button/);
    return { text: "text continuation", finishReason: "stop", usage: {} };
  };
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await executeTurnCommand.call(runtime, "continue", undefined)).response,
      "text continuation",
    );
  assert.equal(questions, 2);
  assert.equal(mediaRequests, 2);
  assert.equal(requests, 4);
  assert.match(JSON.stringify(runtime.messageHistory.borrowReadOnlyRuntimeEntries()), /data:image/);
});

test("partial assistant output prevents media request replay", async () => {
  let questions = 0,
    requests = 0;
  const { runtime, model } = createMockRuntime({ modelStreaming: "on" }, undefined, undefined, {
    permissionBroker: {
      requestPermission: async () => {
        questions++;
        return { decision: "deny" };
      },
    },
  });
  runtime.messageHistory.addUser([image]);
  model.streamText = async function* () {
    requests++;
    yield { type: "text_delta", text: "already visible output" };
    throw wallet();
  };
  await assert.rejects(() => executeTurnCommand.call(runtime, "continue", undefined));
  assert.equal(questions, 0);
  assert.equal(requests, 1);
});
