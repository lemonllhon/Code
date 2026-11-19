import assert from "node:assert/strict";
import test from "node:test";
import type { McpPort } from "@lcode/contracts";
import { registerMcpTools } from "../../mcp/index.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { executeTurnCommand } from "./turn.js";

const paragraph =
  "The prior assistant described a hypothetical environment. Repeating that description does not establish any new result or change the verified state. "
    .repeat(4)
    .trim();

for (const supportsMidConversationSystem of [true, false]) {
  test(`real Runtime projects every completed model/tool step and stores original output (MCS=${supportsMidConversationSystem})`, async () => {
    const tool = "mcp__fixture__inspect";
    const { runtime, model } = createMockRuntime({ mode: "yolo", toolAllowlist: [tool] });
    Object.assign(model, { properties: { ...model.properties, supportsMidConversationSystem } });
    let tools = 0;
    let requests = 0;
    registerMcpTools(
      runtime.registry,
      {
        callTool: async () => ({ content: [{ type: "text", text: `Evidence ${++tools}` }] }),
      } as unknown as McpPort,
      [{ serverName: "fixture", toolName: "inspect", inputSchema: { type: "object" } }],
    );
    model.streamText = async function* (request) {
      const completedSteps = requests++;
      const assistants = request.messages.filter((m) => m.role === "assistant");
      assert.equal(assistants.length, completedSteps);
      for (const [index, message] of assistants.entries()) {
        const body = JSON.stringify(message.content);
        assert.match(body, /Historical assistant reply/);
        assert.match(body, index === 0 ? /hypothetical environment/ : /Prior assistant paragraph/);
        assert.deepEqual(message.toolCalls, [{ id: `call-${index}`, name: tool, input: {} }]);
        assert.ok(
          request.messages.some(
            (m) =>
              m.toolCallId === `call-${index}` &&
              JSON.stringify(m.content).includes(`Evidence ${index + 1}`),
          ),
        );
      }
      if (completedSteps < 3) {
        yield { type: "text_delta", text: paragraph };
        yield {
          type: "tool_call",
          toolCall: { id: `call-${completedSteps}`, name: tool, input: {} },
        };
        yield { type: "finish", finishReason: "tool-calls", usage: {} };
      } else {
        yield { type: "text_delta", text: "Fixture work complete." };
        yield { type: "finish", finishReason: "stop", usage: {} };
      }
    };
    const result = await executeTurnCommand.call(
      runtime,
      "Inspect three fixture records.",
      undefined,
    );
    assert.equal(requests, 4);
    assert.equal(tools, 3);
    assert.ok(result.response.includes("Fixture work complete."));
    const canonical = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
    const assistantBodies = canonical.flatMap((entry) =>
      entry.kind !== "attachment" && entry.message.role === "assistant"
        ? [entry.message.content]
        : [],
    );
    assert.deepEqual(assistantBodies.slice(0, 3), [paragraph, paragraph, paragraph]);
    assert.doesNotMatch(
      JSON.stringify(canonical),
      /Historical assistant reply|Prior assistant paragraph/,
    );
  });
}
