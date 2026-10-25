import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type ModelTextRequest, type ModelTextResult } from "@lcode/contracts";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { executeTurnCommand } from "./turn.js";

for (const mode of ["non-streaming", "end-of-stream", "during-stream"] as const) {
  for (const mcs of [true, false]) {
    test(`Git input repair returns one concise failure and executes only the corrected call (${mode}, MCS=${mcs})`, async (t) => {
      let requests = 0,
        reads = 0;
      const options = { reasoningLevel: "high", speed: "fast" };
      const { runtime, model, storedEvents } = createMockRuntime(
        {
          workingDirectory: process.cwd(),
          workspacePath: process.cwd(),
          mode: "yolo",
          modelStreaming: mode === "non-streaming" ? "off" : "on",
          streamingToolExecution: mode === "during-stream" ? "readOnly" : "off",
          modelSelection: { providerId: "test-provider", modelId: "test-model", options },
          toolAllowlist: ["Git"],
        },
        undefined,
        undefined,
        {
          resolveGitAccount: async (operation) => {
            reads++;
            assert.equal(operation.url, "https://example.invalid/repo.git");
            return {
              status: "ok",
              revision: "fixture",
              choices: [],
              repository: {
                workspacePath: process.cwd(),
                revision: "fixture",
                status: "available",
                partial: false,
                remotes: [],
              },
            };
          },
        },
      );
      t.after(() => runtime.beginShutdown());
      Object.assign(model, {
        options,
        optionSpecs: {
          ...model.optionSpecs,
          reasoningLevel: { values: ["high"] },
          speed: { values: ["fast"] },
        },
        properties: { ...model.properties, supportsMidConversationSystem: mcs },
      });
      function next(request: ModelTextRequest): ModelTextResult {
        assert.deepEqual(model.options, options);
        assert.ok(++requests <= 3, "no hidden retry or duplicate execution");
        if (requests === 1)
          return {
            text: "",
            finishReason: "tool-calls",
            usage: {},
            toolCalls: [
              { id: "missing-url", name: "Git", input: { action: "inspect", cwd: process.cwd() } },
            ],
          };
        if (requests === 2) {
          const feedback = request.messages.find(
            (message) => message.role === "tool" && message.toolCallId === "missing-url",
          );
          assert.ok(feedback?.isError);
          assert.equal(reads, 0);
          assert.match(JSON.stringify(feedback.content), /required parameter `url` is missing/);
          assert.doesNotMatch(
            JSON.stringify(feedback.content),
            /invalid_union|expectedRevision|username/,
          );
          return {
            text: "",
            finishReason: "tool-calls",
            usage: {},
            toolCalls: [
              {
                id: "correct-url",
                name: "Git",
                input: {
                  action: "inspect",
                  cwd: process.cwd(),
                  url: "https://example.invalid/repo.git",
                },
              },
            ],
          };
        }
        assert.equal(
          reads,
          1,
          JSON.stringify(request.messages.filter((message) => message.role === "tool")),
        );
        return { text: "Inspected.", finishReason: "stop", usage: {} };
      }
      model.generateText = async (request) => next(request);
      model.streamText = async function* (request) {
        const result = next(request);
        for (const toolCall of result.toolCalls ?? []) yield { type: "tool_call", toolCall };
        if (result.text) yield { type: "text_delta", text: result.text };
        yield { type: "finish", finishReason: result.finishReason, usage: result.usage };
      };
      const result = await executeTurnCommand.call(
        runtime,
        "Inspect the fixture Git account",
        undefined,
      );
      assert.equal(result.response, "Inspected.");
      assert.equal(reads, 1);
      assert.equal(requests, 3);
      assert.deepEqual(runtime.getSessionModelSelection()?.options, options);
      const errors = storedEvents.filter((event) => event.type === SessionEventType.ToolCallError);
      assert.equal(errors.length, 1);
      assert.match(JSON.stringify(errors[0]), /required parameter `url` is missing/);
      assert.doesNotMatch(JSON.stringify(errors[0]), /invalid_union/);
      const results = runtime.messageHistory
        .borrowReadOnlyRuntimeEntries()
        .filter((entry) => entry.message.role === "tool");
      for (const callId of ["missing-url", "correct-url"])
        assert.equal(results.filter((entry) => entry.message.toolCallId === callId).length, 1);
    });
  }
}
